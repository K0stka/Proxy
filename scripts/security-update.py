#!/usr/bin/env python3
"""Root-owned daily rebuild/test/deploy job. Never changes host firewall or SSH."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

SERVICES = ('control', 'edge', 'files', 'certificates', 'crowdsec')
TEMPLATE_PATH = Path('/var/lib/proxy-handoff/templates.json')
DEPLOYMENTS = Path('/var/lib/proxylogs/host/deployments.jsonl')


@contextmanager
def stage(name):
    started = time.monotonic()
    def report(status):
        print('PROXY_UPDATE ' + time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()) +
              ' ' + status + ' ' + name + f' ({time.monotonic() - started:.1f}s)', flush=True)
    report('START')
    try:
        yield
    except BaseException:
        report('FAILED')
        raise
    report('DONE')


def run(args, *, cwd=None, capture=False, **kwargs):
    # Git checkout files become non-root container inputs; private state keeps 0077.
    if args[0] == 'git':
        kwargs.setdefault('umask', 0o022)
    return subprocess.check_output(args, cwd=cwd, text=True, **kwargs) if capture else subprocess.check_call(args, cwd=cwd, **kwargs)


def compose(directory):
    args = ['docker', 'compose', '-p', 'proxy', '--env-file', str(directory / '.env')]
    for name in ('compose.yaml', 'compose.paths.yaml', 'compose.ssh.yaml'):
        if (directory / name).exists() and (name != 'compose.ssh.yaml' or os.environ.get('PROXY_UPDATE_SSH', 'true') == 'true'):
            args += ['-f', str(directory / name)]
    return args


def extract_candidate(archive, destination):
    previous_umask = os.umask(0o022)
    try:
        with tarfile.open(fileobj=archive) as source:
            source.extractall(destination, filter='data')
    finally:
        os.umask(previous_umask)


def validate_candidate_source(destination):
    """Fail before building if the source archive is incomplete or has no tests."""
    required = ('index.html', 'ui/main.jsx', 'containers/check.Dockerfile')
    missing = [name for name in required if not (destination / name).is_file()]
    tests = list((destination / 'test').glob('*.test.js')) if (destination / 'test').is_dir() else []
    if missing or not tests:
        details = []
        if missing:
            details.append('missing ' + ', '.join(missing))
        if not tests:
            details.append('no JavaScript test files found')
        raise RuntimeError('Candidate source archive is incomplete: ' + '; '.join(details))


def cleanup_docker_artifacts():
    for command in (
        ['docker', 'buildx', 'prune', '--force', '--max-used-space', '4GB'],
        ['docker', 'image', 'prune', '--force'],
    ):
        try:
            result = subprocess.run(command, text=True, capture_output=True, timeout=300)
            if result.returncode:
                print('Docker cleanup warning: ' + (result.stderr.strip() or 'command failed'), flush=True)
            elif result.stdout.strip():
                print('Docker cleanup: ' + result.stdout.strip().splitlines()[-1], flush=True)
        except Exception as error:
            print('Docker cleanup warning: ' + type(error).__name__, flush=True)


def record_outcome(event):
    """The app imports these records and sends an alert while the last update has failed."""
    try:
        fd = os.open(DEPLOYMENTS, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW)
        with os.fdopen(fd, 'a') as output:
            output.write(json.dumps({'time': time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime()),
                                     'event': 'deployment.' + event}) + '\n')
    except OSError:
        pass  # Log storage is optional.


def containers():
    state_file = Path('/var/lib/proxy-handoff/state.json')
    generations = json.loads(state_file.read_text()) if state_file.exists() else {}
    result = []
    for service in SERVICES:
        try:
            result.append(json.loads(run(['docker', 'inspect', generations[service]['container']
                                         if service in generations else 'proxy-' + service + '-1'], capture=True,
                                         stderr=subprocess.DEVNULL))[0])
        except subprocess.CalledProcessError:
            if service != 'crowdsec':
                raise
    return result


def security_mount(templates, fresh):
    """Add the new private socket volume to existing generation templates on upgrade."""
    if fresh['services']['edge'].get('environment', {}).get('PROXY_CROWDSEC_ENABLED') != 'true':
        return
    name = fresh['volumes']['security_ipc']['name']
    run(['docker', 'volume', 'create', name])
    mounts = templates['edge']['mounts']
    templates['edge']['mounts'] = [m for m in mounts if m['Destination'] != '/security-ipc'] + [
        {'Source': name, 'Destination': '/security-ipc', 'RW': False, 'Type': 'volume'}]


def handoff(images=None):
    import socket
    class Connection(http.client.HTTPConnection):
        def connect(self):
            self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.sock.settimeout(self.timeout)
            config = json.loads(Path('/var/lib/proxy-handoff/templates.json').read_text())
            self.sock.connect(str(Path(config['ipc']) / 'edge.sock'))
    connection = Connection('localhost', timeout=90)
    try:
        connection.request('GET' if images is None else 'POST', '/status' if images is None else '/deploy',
                           None if images is None else json.dumps(images), {'Content-Type': 'application/json'})
        response = connection.getresponse()
        response.read()
        if response.status != 200:
            raise RuntimeError(('Broker connection check' if images is None else 'Connection-preserving deployment') +
                               ' failed: HTTP ' + str(response.status) + '; inspect journalctl -u proxy-handoff')
    finally:
        connection.close()


def rollback_images(previous):
    for service, container in zip(SERVICES, previous):
        run(['docker', 'tag', container['Image'], 'proxy-' + service])


def rollback_configuration(config):
    changes = ['LABEL org.krychlic.proxy.managed=true']
    for name in ('Entrypoint', 'Cmd'):
        if config.get(name):
            changes.append(name.upper() + ' ' + json.dumps(config[name]))
    for name, directive in [('User', 'USER'), ('WorkingDir', 'WORKDIR')]:
        if config.get(name):
            changes.append(directive + ' ' + config[name])
    for value in config.get('Env', []):
        key, data = value.split('=', 1)
        if not any(secret in key.upper() for secret in ('TOKEN', 'SECRET', 'KEY', 'PASSWORD')):
            changes.append('ENV ' + key + '=' + json.dumps(data))
    return changes


def preserve_images(previous, work):
    for service, container in zip(SERVICES, previous):
        present = subprocess.run(['docker', 'image', 'inspect', container['Image']],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
        if not present:
            # A running container can outlive pruned image metadata. Export excludes
            # mounted state/keys; import explicitly excludes runtime secret variables.
            print('Reconstructing missing rollback image for ' + service, flush=True)
            archive = work / (service + '-rootfs.tar')
            try:
                run(['docker', 'export', '--output', str(archive), container['Id']])
                changes = rollback_configuration(container['Config'])
                command = ['docker', 'import']
                for change in changes:
                    command += ['--change', change]
                container['Image'] = run(command + [str(archive)], capture=True).strip()
            finally:
                archive.unlink(missing_ok=True)
        run(['docker', 'tag', container['Image'], 'proxy-rollback-' + service + ':latest'])


def health(previous, admin_host, isolation=True):
    current = containers()
    if len(current) < len(SERVICES) and 'PROXY_CROWDSEC_ENABLED=true' in current[1]['Config'].get('Env', []):
        return False
    for container in current:
        if not container['State']['Running'] or container['State'].get('Health', {}).get('Status', 'healthy') != 'healthy':
            print('PROXY_UPDATE Health check: ' + container.get('Name', 'container') + ' is not running or healthy', flush=True)
            return False
    origin = dict(value.split('=', 1) for value in previous[0]['Config']['Env'])['PROXY_ORIGIN']
    connection = http.client.HTTPConnection('127.0.0.1', 3001, timeout=5)
    try:
        connection.request('GET', '/api/auth/status', headers={'Host': urlparse(origin).netloc})
        response = connection.getresponse()
        if response.status != 200 or not json.loads(response.read()).get('enrolled'):
            print('PROXY_UPDATE Health check: private management login is unavailable or not enrolled', flush=True)
            return False
    finally:
        connection.close()
    if admin_host:
        probes = [('/api/auth/status', 200), ('/api/state', 401)]
        if isolation:
            probes.append(('/_proxy/errors/404/index.html', 404))
        for path, expected in probes:
            try:
                with urllib.request.urlopen('https://' + admin_host + path, timeout=5) as response:
                    status = response.status
            except urllib.error.HTTPError as error:
                status = error.code
            if status != expected:
                print(f'PROXY_UPDATE Health check: {path} expected HTTP {expected}, received {status}', flush=True)
                return False
    return True


def deploy(directory, previous, admin_host, rollback_file, check=health,
           rollback_check=lambda previous, host: health(previous, host, isolation=False),
           wait=time.sleep, attempts=36, managed=None, rollback_templates=None):
    if managed is None:
        managed = Path('/var/lib/proxy-handoff/state.json').exists()
    switched = False
    inventory_managed = managed and Path('/var/lib/proxy-handoff/templates.json').exists() and json.loads(
        Path('/var/lib/proxy-handoff/templates.json').read_text()).get('komodoManaged', False)
    selected_services = ['files', 'certificates', 'crowdsec'] if inventory_managed else []
    try:
        if managed:
            with stage('Start CrowdSec and wait for health'):
                run(compose(directory) + ['up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '180', 'crowdsec'])
            images = {service: run(['docker', 'image', 'inspect', 'proxy-' + service,
                                   '--format', '{{.Id}}'], capture=True).strip() for service in ['control', 'edge']}
            with stage('Activate edge and controller generations'):
                handoff(images)
            switched = True
        with stage('Update supporting services'):
            run(compose(directory) + ['up', '-d', '--no-build', '--pull', 'never', *selected_services])
        for _ in range(attempts):
            try:
                if check(previous, admin_host):
                    return
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
            wait(5)
        raise RuntimeError('Candidate health verification failed')
    except BaseException:
        print('PROXY_UPDATE Rolling back deployment; restoring previous images and environment', flush=True)
        if rollback_templates is not None:
            temporary = TEMPLATE_PATH.with_suffix('.restore')
            shutil.copyfile(rollback_templates, temporary)
            temporary.chmod(0o600)
            temporary.replace(TEMPLATE_PATH)
        if switched:
            handoff({service: previous[SERVICES.index(service)]['Image'] for service in ['control', 'edge']})
        rollback_images(previous)
        run(compose(directory) + ['-f', str(rollback_file), 'up', '-d', '--no-build', '--pull', 'never', *selected_services])
        for _ in range(attempts):
            try:
                if rollback_check(previous, admin_host):
                    break
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
            wait(5)
        else:
            raise RuntimeError('Candidate and rollback health verification failed; operator attention required')
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path('/etc/komodo/stacks/proxy'))
    parser.add_argument('--state', type=Path, default=Path('/var/lib/proxy-security-updates'))
    args = parser.parse_args()
    os.umask(0o077)
    args.state.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = open(args.state / 'update.lock', 'w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print('Another proxy security update is running', flush=True)
        return
    repo = args.repo.resolve(strict=True)
    if run(['git', 'status', '--porcelain'], cwd=repo, capture=True).strip():
        raise RuntimeError('Deployment checkout has local changes; refusing to overwrite them')
    with stage('Fetch repository revision'):
        run(['git', 'fetch', 'origin', 'main'], cwd=repo)
    run(['git', 'merge-base', '--is-ancestor', 'HEAD', 'origin/main'], cwd=repo)
    revision = run(['git', 'rev-parse', 'origin/main'], cwd=repo, capture=True).strip()
    last_success = args.state / 'last-success.json'
    if last_success.exists() and json.loads(last_success.read_text()).get('revision') == revision:
        print('No repository changes since the last successful update; skipping build and deployment', flush=True)
        return
    if shutil.disk_usage(args.state).free < 5 * 1024 ** 3:
        raise RuntimeError('At least 5 GiB of free disk space is required')
    previous = containers()
    if Path('/var/lib/proxy-handoff/state.json').exists():
        with stage('Verify controller and edge broker connection before building'):
            handoff()
    print('PROXY_UPDATE Target revision: ' + revision, flush=True)
    configuration = json.loads(run(compose(repo) + ['config', '--format', 'json'], capture=True))
    # This updater supports this deployment's explicit host-storage overrides only.
    state_mount = next(m for m in configuration['services']['control']['volumes'] if m['target'] == '/state')
    if state_mount['type'] != 'bind':
        raise RuntimeError('Set compose.paths.yaml host storage before enabling this updater')
    db_path = Path(state_mount['source']) / 'proxy.db'
    with sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True) as database:
        settings = json.loads(database.execute("SELECT value FROM data WHERE key='settings'").fetchone()[0])
    environment_hash = hashlib.sha256((repo / '.env').read_bytes()).digest()
    work = Path(tempfile.mkdtemp(prefix='run-', dir=args.state))
    template_backup = work / 'rollback.templates.json' if TEMPLATE_PATH.exists() else None
    if template_backup is not None:
        shutil.copyfile(TEMPLATE_PATH, template_backup)
    with stage('Preserve rollback images'):
        preserve_images(previous, work)
    rollback_file = work / 'rollback.compose.json'
    rollback_file.write_text(json.dumps({'services': {service: {'image': container['Image']} for service, container in zip(SERVICES, previous)}}))
    with sqlite3.connect(db_path.as_uri() + '?mode=ro', uri=True) as source:
        with sqlite3.connect(work / 'control-backup.db') as destination:
            source.backup(destination)
    candidate = work / 'source'
    candidate.mkdir()
    with tempfile.TemporaryFile() as archive:
        subprocess.check_call(['git', 'archive', revision], cwd=repo, stdout=archive)
        archive.seek(0)
        extract_candidate(archive, candidate)
    validate_candidate_source(candidate)
    shutil.copyfile(repo / '.env', candidate / '.env')
    try:
        # No build/pull operation may change a running container before these tests pass.
        # Refresh OS package layers daily; reuse unchanged layers between updates.
        refresh = ['--build-arg', 'PROXY_SECURITY_REFRESH=' + time.strftime('%Y-%m-%d', time.gmtime())]
        with stage('Build validation image and run application tests'):
            run(['docker', 'build', '--pull', *refresh, '-f', 'containers/check.Dockerfile', '-t', 'proxy-security-check', '.'], cwd=candidate)
        with stage('Build service images'):
            run(compose(candidate) + ['build', '--pull', *refresh, *SERVICES], cwd=candidate)
        with stage('Run isolated container and CrowdSec integration tests'):
            run(['docker', 'run', '--rm', '--memory', '768m', '--cpus', '1',
                 '--mount', 'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock',
                 '--env', 'PROXY_SKIP_BUILD=true', '--env', 'PROXY_TEST_SOURCE=' + str(candidate),
                 'proxy-security-check'])
        if [c['Id'] for c in containers()] != [c['Id'] for c in previous] or environment_hash != hashlib.sha256((repo / '.env').read_bytes()).digest():
            raise RuntimeError('Deployment changed during validation; refusing concurrent deployment')
        if run(['git', 'status', '--porcelain'], cwd=repo, capture=True).strip():
            raise RuntimeError('Checkout changed during validation')
        run(['git', 'merge', '--ff-only', revision], cwd=repo)
        if Path('/var/lib/proxy-handoff/state.json').exists():
            template_path = Path('/var/lib/proxy-handoff/templates.json')
            templates = json.loads(template_path.read_text())
            if templates.get('komodoManaged'):
                fresh = json.loads(run(compose(repo) + ['config', '--format', 'json'], capture=True))
                security_mount(templates, fresh)
                for service in ['control', 'edge']:
                    templates[service]['config']['Env'] = [key + '=' + str(value) for key, value in
                        fresh['services'][service].get('environment', {}).items() if value is not None]
                temporary = template_path.with_suffix('.new')
                temporary.write_text(json.dumps(templates)); temporary.chmod(0o600); temporary.replace(template_path)
            mapping_path = Path('/var/lib/proxy-handoff/image-revisions.json')
            mapping = json.loads(mapping_path.read_text()) if mapping_path.exists() else {}
            for service in ['control', 'edge']:
                image = run(['docker', 'image', 'inspect', 'proxy-' + service, '--format', '{{.Id}}'], capture=True).strip()
                mapping[image] = revision
            temporary = mapping_path.with_suffix('.new')
            temporary.write_text(json.dumps(mapping))
            temporary.chmod(0o600)
            temporary.replace(mapping_path)
        with stage('Deploy and verify management, authentication and asset isolation'):
            deploy(repo, previous, settings.get('adminHostname'), rollback_file, rollback_templates=template_backup)
    except BaseException:
        # Do not overwrite tags from a concurrent Komodo deployment. deploy() handles
        # its own rollback after it starts replacing running containers.
        if template_backup is not None:
            temporary = TEMPLATE_PATH.with_suffix('.restore')
            shutil.copyfile(template_backup, temporary)
            temporary.chmod(0o600)
            temporary.replace(TEMPLATE_PATH)
        if [c['Id'] for c in containers()] == [c['Id'] for c in previous]:
            rollback_images(previous)
        raise
    finally:
        # Candidate .env is never kept with the retained rollback metadata.
        if candidate.exists():
            shutil.rmtree(candidate)
        # Failed validations also create build cache and dangling intermediate images.
        with stage('Remove unused build cache and images'):
            cleanup_docker_artifacts()
    (args.state / 'last-success.json').write_text(json.dumps({
        'time': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'revision': revision,
        'backup': str(work / 'control-backup.db'),
    }))
    # Keep the current rollback images and seven private SQLite recovery snapshots.
    for old in sorted(args.state.glob('run-*'), key=lambda p: p.stat().st_mtime, reverse=True)[7:]:
        if old.is_dir() and not old.is_symlink() and old.parent.resolve() == args.state.resolve():
            shutil.rmtree(old)
    print('Proxy security update passed tests and health verification', flush=True)
    print('PROXY_DEPLOYED_REVISION=' + revision, flush=True)
    record_outcome('update_succeeded')


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        main()
    except Exception as error:
        detail = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        if isinstance(error, OSError):
            detail += ': ' + str(error.strerror) + ' at ' + str(error.filename)
        elif isinstance(error, subprocess.CalledProcessError):
            detail += ': exit ' + str(error.returncode) + ' from ' + str(error.cmd[0])
        print('Proxy security update failed: ' + detail, file=sys.stderr, flush=True)
        record_outcome('update_failed')
        sys.exit(1)
