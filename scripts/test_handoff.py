import http.server
import importlib.util
import io
import json
import socketserver
import threading
from pathlib import Path
import unittest
import tempfile
import os
from unittest.mock import patch, Mock

spec = importlib.util.spec_from_file_location('handoff', Path(__file__).with_name('proxy-handoff.py'))
handoff = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handoff)


def published(path, identifier='one'):
    view = handoff.Published()
    view.publish({'edge': {'id': identifier, 'socket': str(path)}, 'control': {'ip': '127.0.0.1'}})
    return view


class FakeEdge(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class EdgeHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        self.answer()

    def do_POST(self):
        self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.answer()

    def answer(self):
        if self.path == '/events':
            self.protocol_version = 'HTTP/1.1'
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()
            try:
                for text in [b': connected\n\n', b'event: logs\ndata: {}\n\n']:
                    self.wfile.write(b'%x\r\n%s\r\n' % (len(text), text))
                self.server.release.wait(10)
                self.wfile.write(b'0\r\n\r\n')
            except OSError:
                pass
            return
        status, body = self.server.answers[self.path.partition('?')[0]]
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass


class TestHandler(handoff.Handler):
    def peer_uid(self):
        return self.server.uid


class BrokerSocketTests(unittest.TestCase):
    """A real broker listener in front of a fake edge, both on Unix sockets."""
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.edge = self.serve(FakeEdge, 'edge.sock', EdgeHandler)
        self.edge.release = threading.Event()
        self.addCleanup(self.edge.release.set)
        self.edge.answers = {}

        class Server(handoff.Server):
            permits = threading.BoundedSemaphore(8)
            stream_permits = threading.BoundedSemaphore(2)
            streaming = set()

        self.server = self.serve(Server, 'broker.sock', TestHandler)
        self.server.uid = 10001
        self.broker = self.server.broker = Mock()
        self.broker.lock = threading.RLock()
        self.broker.state = {'edge': {'socket': str(Path(self.directory.name) / 'edge.sock')}}
        self.broker.published = published(self.broker.state['edge']['socket'])

    def serve(self, factory, name, handler):
        server = factory(str(Path(self.directory.name) / name), handler)
        threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def call(self, path, method='GET', body=None):
        connection = handoff.UnixHTTP(Path(self.directory.name) / 'broker.sock', timeout=5)
        self.addCleanup(connection.close)
        connection.request(method, path, body)
        return connection.getresponse()

    def subscribe(self):
        response = self.call('/events')
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers['Content-Type'], 'text/event-stream')
        received = b''
        while b'event: logs' not in received:
            received += response.read1(100)
        return response

    def test_events_stream_without_the_lock_or_short_request_permits(self):
        self.edge.answers['/logs'] = (200, b'{"events":[]}')
        locked, done = threading.Event(), threading.Event()

        def hold():
            with self.broker.lock:
                locked.set()
                done.wait(10)

        threading.Thread(target=hold, daemon=True).start()
        self.addCleanup(done.set)
        self.assertTrue(locked.wait(5))
        streams = [self.subscribe(), self.subscribe()]
        for _ in range(12):  # More than the 8 connection permits, all while locked.
            self.assertEqual(self.call('/logs?limit=1').read(), b'{"events":[]}')
        rejected = self.call('/events')
        self.assertEqual(rejected.status, 503)
        rejected.read()
        self.edge.release.set()
        for stream in streams:
            stream.read()  # The edge ending a stream ends the subscriber's.

    def test_switching_generations_disconnects_subscribers_and_frees_their_slots(self):
        for number in range(5):
            response = self.subscribe()
            self.broker.published.publish({'edge': {'id': str(number), 'socket': self.broker.state['edge']['socket']},
                                           'control': {}})
            response.read()

    def test_only_the_controller_and_root_may_subscribe(self):
        for uid in [10002, 12345]:
            self.server.uid = uid
            self.assertEqual(self.call('/events').status, 403)
        self.server.uid = 10001
        self.assertEqual(self.call('/events', 'POST', b'').status, 403)

    def test_edge_errors_keep_status_and_message_but_never_paths(self):
        for status, body, expected in [
            (400, b'{"error":"Invalid alert cursor"}', 'Invalid alert cursor'),
            (409, b'{"error":"Certificate for a.example is not ready"}', 'Certificate for a.example is not ready'),
            (500, b'{"error":"open /runtime/edge.db failed"}', 'Edge operation failed'),
            (502, b'<html>private</html>', 'Edge operation failed'),
        ]:
            for path, method in [('/alerts', 'GET'), ('/security/release', 'POST')]:
                self.edge.answers[path] = (status, body)
                with patch.object(handoff, 'audit'):
                    response = self.call(path, method, b'{}' if method == 'POST' else None)
                    self.assertEqual(response.status, status)
                    self.assertEqual(json.loads(response.read()), {'error': expected})

    def test_forwarded_responses_are_byte_exact_up_to_the_controller_limit(self):
        body = b'{"events":"' + b'x' * (handoff.MAX_FORWARD_BYTES - 13) + b'"}'
        self.edge.answers['/logs'] = (200, body)
        self.assertEqual(self.call('/logs').read(), body)
        self.edge.answers['/logs'] = (200, body + b' ')
        with patch.object(handoff, 'audit'):
            response = self.call('/logs')
            self.assertEqual(response.status, 502)
            self.assertIn('too large', json.loads(response.read())['error'])

    def test_handoff_failures_stay_generic_and_publish_failures_give_a_reason(self):
        for error, status, message in [
            (RuntimeError('/var/lib/secret token=abc'), 503, handoff.GENERIC_FAILURE),
            (handoff.HandoffError(502, 'Publishing failed: NGINX rejected the new configuration.'), 502,
             'Publishing failed: NGINX rejected the new configuration.'),
        ]:
            self.broker.apply.side_effect = error
            with patch.object(handoff, 'audit'):
                response = self.call('/apply', 'POST', b'{}')
                self.assertEqual(response.status, status)
                self.assertEqual(json.loads(response.read()), {'error': message})


class HandoffTests(unittest.TestCase):
    def test_candidate_failure_reasons_never_echo_log_content(self):
        snapshot = {'settings': {'domains': [{'name': 'example.com'}]}, 'routes': []}
        self.assertEqual(handoff.failure_reason('Problem: Certificate for example.com is not ready; issue', snapshot),
                         'the certificate for example.com is not ready; issue it before publishing')
        self.assertNotIn('secret', handoff.failure_reason('Certificate for secret.invalid is not ready', snapshot))
        self.assertEqual(handoff.failure_reason(
            'NGINX preflight failed: /tls/x\nProblem: NGINX rejected the candidate configuration.', snapshot),
            'NGINX rejected the new configuration')
        self.assertIsNone(handoff.failure_reason('TOKEN=abc /var/lib crashed', snapshot))

    def test_crashed_candidate_reports_its_reason_and_is_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            broker = handoff.Broker.__new__(handoff.Broker)
            broker.config = {'edge': {'config': {'Env': []}, 'host': {'Tmpfs': {}}, 'mounts': []}}
            broker.state = {'edge': {'ip': 'a'}, 'control': {'ip': 'b'}, 'draining': []}
            broker.vip = '203.0.113.10'
            broker.address, broker.persist, broker.remove = Mock(), Mock(), Mock()
            broker.generation_name = Mock(return_value='edge-test-0')
            real_read = Path.read_text

            def read_text(path):
                return 'MemAvailable: 9999999 kB' if str(path) == '/proc/meminfo' else real_read(path)

            with patch.object(handoff, 'STATE', Path(directory)), patch.object(handoff.Path, 'read_text', read_text), \
                    patch.object(handoff, 'run', return_value=''), patch.object(handoff.os, 'chown'), \
                    patch.object(handoff, 'docker', return_value={'Id': 'c'}), patch.object(handoff, 'audit'), \
                    patch.object(handoff, 'request', side_effect=OSError), \
                    patch.object(handoff, 'inspect', return_value={'State': {'Status': 'restarting'}}), \
                    patch.object(handoff, 'container_logs', return_value='NGINX rejected the candidate configuration'):
                with self.assertRaisesRegex(handoff.HandoffError, 'NGINX rejected the new configuration') as raised:
                    broker.new('edge', 'image', {'settings': {}, 'routes': []})
                self.assertEqual(raised.exception.status, 502)
                broker.remove.assert_called_once()
                self.assertEqual(broker.state['pending'], [])

    def test_readers_see_only_committed_generations_and_delay_removal(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.published = published('/old.sock', 'old')
        broker.state = {'edge': {'id': 'old'}, 'control': {'ip': '127.0.0.1'}, 'draining': []}
        broker.persist, broker.drop_destinations, broker.remove = Mock(), Mock(), Mock()
        seen = []
        broker.routes = Mock(side_effect=lambda: seen.append(broker.published.target['id']))
        response = Mock()
        response.getresponse.return_value.status = 500
        with patch.object(handoff.http.client, 'HTTPConnection', return_value=response), patch.object(handoff, 'audit'):
            with self.assertRaises(RuntimeError):
                broker.activate({'id': 'bad', 'status': {}})
            self.assertEqual(broker.published.target['id'], 'old')
            response.getresponse.return_value.status = 200
            broker.activate({'id': 'new', 'status': {}, 'socket': '/new.sock'})
        self.assertEqual(broker.published.target['id'], 'new')
        self.assertEqual(set(seen), {'old'})
        removed = threading.Event()
        with broker.published.lease() as target:
            thread = threading.Thread(target=lambda: (broker.published.quiesce(target['id']), removed.set()))
            thread.start()
            self.assertFalse(removed.wait(.05))
        self.assertTrue(removed.wait(5))
        thread.join()
    def test_generation_mounts_keep_named_volumes_registered_with_docker(self):
        self.assertEqual(handoff.mount_bind({'Type': 'volume', 'Name': 'proxy_edge_ipc',
            'Source': '/var/lib/docker/volumes/proxy_edge_ipc/_data', 'Destination': '/ipc', 'RW': True}),
            'proxy_edge_ipc:/ipc:rw')
        self.assertEqual(handoff.mount_bind({'Type': 'volume', 'Source': 'proxy_security_ipc',
            'Destination': '/security-ipc', 'RW': False}), 'proxy_security_ipc:/security-ipc:ro')
        self.assertEqual(handoff.mount_bind({'Type': 'bind', 'Source': '/srv/state',
            'Destination': '/state', 'RW': True}), '/srv/state:/state:rw')

    def test_controller_can_read_observability_but_other_peers_and_methods_cannot(self):
        handler = handoff.Handler.__new__(handoff.Handler)
        handler.connection = Mock()
        handler.headers = {}
        handler.rfile, handler.wfile = io.BytesIO(), io.BytesIO()
        handler.server = Mock()
        handler.server.broker.lock = __import__('threading').RLock()
        handler.server.broker.state = {'edge': {'socket': '/active/edge.sock'}}
        handler.server.broker.published = published('/active/edge.sock')
        handler.send_response, handler.send_header, handler.end_headers = Mock(), Mock(), Mock()
        for uid, method, path, expected in [
            (10001, 'GET', '/logs?from=2026-10-19&services=abc', 200),
            (10001, 'GET', '/log-summary?period=day', 200),
            (10001, 'GET', '/monitoring', 200),
            (10001, 'GET', '/alerts?after=123', 200),
            (10001, 'GET', '/security?period=today', 200),
            (10001, 'POST', '/security/configure', 200),
            (10001, 'POST', '/security/release', 200),
            (10001, 'POST', '/security/update', 200),
            (10002, 'GET', '/logs', 403),
            (12345, 'GET', '/logs', 403),
            (10001, 'POST', '/logs', 403),
            (10001, 'GET', '/logs/other', 403),
            (10001, 'GET', '/deploy?logs=1', 403),
        ]:
            with self.subTest(uid=uid, method=method, path=path):
                handler.connection.getsockopt.return_value = __import__('struct').pack('3i', 123, uid, 10000)
                handler.command, handler.path = method, path
                handler.send_response.reset_mock()
                with patch.object(handoff, 'forward', return_value=(200, b'{"events": []}')) as forward:
                    handler.handle_request()
                    handler.send_response.assert_called_once_with(expected)
                    if expected != 200:
                        forward.assert_not_called()
                    elif method == 'GET':
                        forward.assert_called_once_with('/active/edge.sock', method, path)
                    else:
                        forward.assert_called_once_with('/active/edge.sock', method, path, None)

    def test_idle_retirement_allows_metadata_to_update_but_keeps_hard_deadline(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.lock = __import__('threading').RLock()
        broker.config = {'komodoManaged': True}
        entry = {'id': 'old', 'role': 'edge', 'deadline': 3600}
        broker.state = {'draining': [entry]}
        broker.drop_destinations, broker.remove, broker.persist = Mock(), Mock(), Mock()
        with patch.object(handoff, 'generation_count', return_value=0), patch('komodo_inventory.update_running', return_value=False), patch.object(handoff, 'audit'):
            with patch.object(handoff.time, 'time', return_value=0): broker.reap()
            with patch.object(handoff.time, 'time', return_value=29): broker.reap()
            broker.remove.assert_not_called()
            with patch.object(handoff.time, 'time', return_value=30): broker.reap()
            broker.remove.assert_called_once_with(entry)
        broker.remove.reset_mock()
        entry = {'id': 'old-2', 'role': 'edge', 'deadline': 3600, 'idleRetireAfter': 5000}
        broker.state = {'draining': [entry]}
        with patch.object(handoff, 'generation_count', return_value=0), patch.object(handoff.time, 'time', return_value=3600), patch.object(handoff, 'audit'):
            broker.reap()
            broker.remove.assert_called_once_with(entry)

    def test_komodo_operator_stop_is_preserved_without_status_agents(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.config = {'komodoManaged': True}
        broker.state = {'edge': {'container': 'edge'}, 'control': {'container': 'control'},
                        'draining': [{'role': 'edge', 'container': 'old-edge'}]}
        broker.lock = __import__('threading').RLock()
        broker.routes, broker.persist = Mock(), Mock()
        with patch.object(handoff, 'inspect', return_value={'State': {'Status': 'exited'}}), patch.object(handoff, 'audit'), patch.object(handoff, 'docker') as docker:
            broker.watch_agents()
            docker.assert_called_once_with('POST', '/containers/old-edge/stop?t=5')
        self.assertEqual(broker.state['paused'], ['control', 'edge'])
        with patch.object(handoff, 'inspect', return_value={'State': {'Status': 'running'}}), patch.object(handoff, 'audit'):
            broker.watch_agents()
        self.assertEqual(broker.state['paused'], [])

    def test_generation_names_use_commit_and_monotonic_role_counter(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'image-revisions.json').write_text(json.dumps({'image': 'abcdef' + '0' * 34}))
            broker = handoff.Broker.__new__(handoff.Broker)
            broker.state = {}
            with patch.object(handoff, 'STATE', root), patch.object(handoff, 'run', return_value='edge-abcdef-0'):
                self.assertEqual(broker.generation_name('edge', 'image'), 'edge-abcdef-1')
                self.assertEqual(broker.generation_name('edge', 'image'), 'edge-abcdef-2')
                self.assertEqual(broker.generation_name('control', 'image'), 'control-abcdef-0')

    def test_operator_retirement_only_removes_draining_generations(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        old = {'id': 'old', 'role': 'edge'}
        broker.state = {'edge': {'id': 'active-edge'}, 'control': {'id': 'active-control'}, 'draining': [old]}
        broker.drop_destinations, broker.remove, broker.persist = Mock(), Mock(), Mock()
        with patch.object(handoff, 'generation_count', return_value=7), patch.object(handoff, 'audit') as audit:
            self.assertEqual(broker.force_retire(), {'retired': ['old']})
            broker.remove.assert_called_once_with(old)
            audit.assert_called_once_with('forced_retirement', generation='old', role='edge',
                                          remainingConnections=7, reason='operator')
        broker.state['draining'] = [broker.state['edge']]
        with self.assertRaisesRegex(RuntimeError, 'active generation'):
            broker.force_retire()

    def test_listener_set_is_bounded_and_ingress_is_fixed(self):
        route = {'published': True, 'kind': 'udp', 'ingressIP': '203.0.113.10',
                 'ports': '27015,27020,27025-27027'}
        self.assertEqual(handoff.ports({'routes': [route]}, '203.0.113.10'),
                         [['tcp', 80], ['tcp', 443], ['udp', 27015], ['udp', 27020],
                          ['udp', 27025], ['udp', 27026], ['udp', 27027]])
        for value in ['0', '65536', '1-65535', '80; shell', '100-1']:
            with self.assertRaises(ValueError):
                handoff.ports({'routes': [{**route, 'ports': value}]}, '203.0.113.10')
        with self.assertRaises(ValueError):
            handoff.ports({'routes': [route]}, '203.0.113.11')

    def test_ready_backend_is_enabled_before_old_backend_is_quiesced(self):
        existing = '-A -t 203.0.113.10:443 -s rr\n-a -t 203.0.113.10:443 -r 10.254.240.2:443 -m -w 1'
        with patch.object(handoff, 'run', return_value=existing) as run:
            handoff.configure_service('203.0.113.10', 'tcp', 443,
                                      {'10.254.240.2': 0, '10.254.240.3': 1})
            commands = [call.args[0] for call in run.call_args_list]
            self.assertIn('10.254.240.3:443', commands[1])
            self.assertEqual(commands[1][-1], '1')
            self.assertIn('10.254.240.2:443', commands[2])
            self.assertEqual(commands[2][-1], '0')

    def test_retirement_keeps_active_flows_until_one_hour_and_audits_forced_count(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.lock = __import__('threading').RLock()
        entry = {'id': 'old', 'role': 'edge', 'ip': '10.254.240.2', 'deadline': 3600}
        broker.state = {'draining': [entry]}
        broker.drop_destinations = Mock()
        broker.remove = Mock()
        broker.persist = Mock()
        with patch.object(handoff, 'generation_count', return_value=3), patch.object(handoff.time, 'time', return_value=3599), patch.object(handoff, 'audit') as audit:
            broker.reap()
            broker.remove.assert_not_called()
            audit.assert_not_called()
        with patch.object(handoff, 'generation_count', return_value=3), patch.object(handoff.time, 'time', return_value=3600), patch.object(handoff, 'audit') as audit:
            broker.reap()
            broker.remove.assert_called_once_with(entry)
            audit.assert_called_once_with('forced_retirement', generation='old', role='edge', remainingConnections=3)

    def test_application_peer_cannot_deploy_images(self):
        handler = handoff.Handler.__new__(handoff.Handler)
        handler.connection = Mock()
        handler.connection.getsockopt.return_value = __import__('struct').pack('3i', 123, 10001, 10000)
        handler.headers = {'Content-Length': '2'}
        handler.rfile = io.BytesIO(b'{}')
        handler.wfile = io.BytesIO()
        handler.command, handler.path = 'POST', '/deploy'
        handler.server = Mock()
        handler.server.broker.lock = __import__('threading').RLock()
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        handler.handle_request()
        handler.send_response.assert_called_once_with(403)
        handler.server.broker.deploy.assert_not_called()
        handler.path = '/retire-draining'
        handler.send_response.reset_mock()
        handler.rfile = io.BytesIO(b'{}')
        handler.handle_request()
        handler.send_response.assert_called_once_with(403)
        handler.server.broker.force_retire.assert_not_called()

    def test_failed_handoff_restores_routing_and_registry(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        old = {'id': 'old', 'role': 'edge'}
        candidate = {'id': 'new', 'role': 'edge'}
        broker.state = {'edge': old.copy(), 'control': {}, 'draining': [], 'snapshot': {'version': 'old'}}
        broker.routes = Mock(side_effect=[RuntimeError('failed switch'), None])
        broker.persist, broker.drop_destinations, broker.remove = Mock(), Mock(), Mock()
        with patch.object(handoff, 'audit') as audit:
            with self.assertRaises(RuntimeError):
                broker.activate(candidate, snapshot={'version': 'new'})
            self.assertEqual(broker.state['edge'], old)
            self.assertEqual(broker.state['snapshot'], {'version': 'old'})
            broker.drop_destinations.assert_called_once_with(candidate)
            audit.assert_called_once_with('rollback', generation='new')

    def test_agent_recreation_keeps_traffic_but_explicit_stop_propagates(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.lock = __import__('threading').RLock()
        broker.agent_stopped_since = {}
        broker.state = {'edge': {'container': 'active'}, 'control': {},
                        'draining': [{'role': 'edge', 'container': 'draining'}]}
        broker.routes, broker.persist = Mock(), Mock()
        def state(name):
            return {'State': {'Status': 'created' if name == 'proxy-edge-1' else 'running'}}
        with patch.object(handoff, 'inspect', side_effect=state), patch.object(handoff, 'docker') as docker:
            broker.watch_agents()
            docker.assert_not_called()
        def stopped(name):
            return {'State': {'Status': 'exited' if name == 'proxy-edge-1' else 'running'}}
        with patch.object(handoff, 'inspect', side_effect=stopped), patch.object(handoff, 'docker') as docker, patch.object(handoff, 'audit'):
            with patch.object(handoff.time, 'time', return_value=0):
                broker.watch_agents()
                docker.assert_not_called()
            with patch.object(handoff.time, 'time', return_value=5):
                broker.watch_agents()
                self.assertEqual(docker.call_count, 2)
                self.assertIn('edge', broker.state['paused'])

    def test_cleanup_does_not_follow_application_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            identifier = 'a' * 32
            (root / identifier).mkdir()
            sentinel = root / 'keep.txt'
            sentinel.write_text('keep')
            (root / identifier / 'link').symlink_to(sentinel)
            broker = handoff.Broker.__new__(handoff.Broker)
            broker.state = {}
            with patch.object(handoff, 'STATE', root), patch.object(handoff, 'run', return_value='[{"addr_info": []}]'):
                broker.remove({'id': identifier, 'ip': '10.254.240.2', 'role': 'edge'})
            self.assertEqual(sentinel.read_text(), 'keep')
            self.assertFalse((root / identifier).exists())

    def test_changed_komodo_images_request_only_the_fixed_tested_update_job(self):
        broker = handoff.Broker.__new__(handoff.Broker)
        broker.lock = __import__('threading').RLock()
        broker.state = {'draining': [], 'control': {'image': 'old'}, 'edge': {'image': 'old'}}
        broker.persist = Mock()
        agent = {'Image': 'new', 'Config': {'Env': ['PROXY_HANDOFF_AGENT=true']}}
        with patch.object(handoff, 'inspect', return_value=agent), patch.object(handoff.subprocess, 'run') as run, patch.object(handoff, 'audit'), patch.object(handoff.time, 'time', return_value=10000):
            run.return_value.returncode = 1
            broker.check_agent_updates()
            self.assertEqual(run.call_args.args[0], ['systemctl', 'start', '--no-block', 'proxy-security-update.service'])
            self.assertEqual(run.call_count, 2)
            broker.check_agent_updates()
            self.assertEqual(run.call_count, 2)


if __name__ == '__main__':
    unittest.main()
