# Connection-preserving deployments

The VPS uses Linux IPVS to keep public IPs, DNS, ports and client source IPs intact.
UFW checks incoming traffic before IPVS dispatches it. A separate nftables input
guard drops direct remote access to the private generation addresses in
10.254.240.0/24. That range is also excluded from configurable backend destinations.
No application container receives Docker access or networking-administration capabilities.

Root's `proxy-handoff.service` listens only on the existing private Unix edge IPC
socket. Kernel peer credentials restrict application operations to the controller
UID; only a root peer can select version image IDs. The broker uses root-private,
fixed container templates and never accepts Docker options, paths or commands from
an application request. Candidates keep the existing read-only filesystem,
capability limits, non-root application users, resource limits and private mounts.

Changes and deployments run one at a time under the broker's lock. Status, network,
log, log summary, monitoring, alert and security reads do not wait for it: they use
the last committed generations, so a switch in progress (or one that rolls back) is
never visible, and a generation is not removed while such a read is running.
Live event streams (`/events`) have their own limit of 32, separate from the 8 slots
for other requests. A switch disconnects streams to the previous edge; the browser
reconnects to the new one. Edge errors reach the application with their status and
message (messages naming filesystem paths are withheld). A failed publish states a
known cause, such as a certificate that is not ready or a rejected NGINX
configuration; other handoff failures stay generic and are in the deployment audit.

Configuration changes start a checked edge generation instead of reloading UDP
workers. Version updates start both a controller and an edge from tested images.
TLS, management isolation and readiness checks precede the switch. New flows use
the replacement; existing flows stay on their old generation. Failed switches
restore the previous destinations. Generation state survives broker restarts.

Old generations retire when their IPVS flow count reaches zero. At one hour they
are forcibly retired, interrupting any remaining flows. The deployment audit records
the generation, role, deadline policy and remaining count (null for pre-migration
connections that IPVS cannot count). At most 16 draining generations are allowed;
IPVS expires flows whose backend has been removed, allowing reconnecting UDP
clients to reach the current instance instead of remaining pinned to a dead one.
further changes fail safely rather than evicting active sessions prematurely.
The broker also refuses overlap when less than 512 MiB of memory is available.
All generations share a 2 GiB memory ceiling and a 2,048-process ceiling, protecting
the rest of the host from accumulation of old instances.

Deployment audit: `/var/lib/proxylogs/host/deployments.jsonl` and
`journalctl -u proxy-handoff.service`. Persistent management audit:
`/var/lib/proxylogs/audit/events.jsonl`. Both files are private and rotated
for 14 archives. Application logs are available from the active container IDs in
`/var/lib/proxy-handoff/state.json`; that file and templates are root-only.
Komodo's Update Proxy Procedure owns version updates and the daily schedule.
The proxy Stack lists the real active/draining containers using a root-generated
Compose inventory; status agents are no longer used in this mode. Names identify
role, six-character source revision, and a persistent increasing counter.
Force Retire Old Proxy Containers is a separate manual Procedure that audits
and removes only draining generations. See [Komodo maintenance](KOMODO-MAINTENANCE.md)
for the workflow, security boundary, and components that run directly on the host.

Host prerequisites: `ipvsadm`, nftables and the kernel `ip_vs_rr` module. The
current deployment supports its single public IPv4 ingress address; other address
layouts fail closed and need explicit implementation/testing before use. It does
not change DNS, public UFW allow rules, Tailscale Serve, SSH or unrelated Docker
networks. Host/kernel restarts and incompatible database migrations still require
maintenance planning; an overlap cannot preserve processes across a host reboot.

The first migration tracks active UDP traffic through the old listener for at least
60 seconds before switching. Legacy TCP listeners are retained for the full hour
because connections established before IPVS was enabled are not in its counters.
The original Compose containers remain in place during that first drain.
This one-time migration has completed on the VPS. The old status-agent mode
remains available for installations that have not enabled Komodo inventory mode.

Isolated kernel regression test (root): `python3 scripts/test_handoff_network.py`.
It uses disposable network namespaces and synthetic traffic, never production
listeners. Unit tests cover peer authorization, input bounds, cutover ordering,
rollback and forced retirement. The normal application/container suites continue
to test the standalone deployment with handoff mode disabled.
