# Proxy — proposed design

One Komodo stack on the VPS, with a Tailscale HTTPS management address, an optional authenticated public admin hostname, and NGINX handling public traffic. The implementation is available in this workspace; see README.md for setup and verification. It has not been deployed on the user's servers or independently security-audited. The controller uses Node's built-in SQLite rather than Go to match the available toolchain and avoid a native database dependency.

## Product

The main screen is a routing workspace: discovered services on one side, their public hostname or port mapping on the other. Select a service and port, choose a hostname, check reachability, then publish. No configuration editor is required.

Navigation: **Routes · Services · Folders · Domains · Logs · Security · Settings**.

- **Routes:** The home screen. A summary says whether anything is wrong (unreachable backends, certificates, logging, CrowdSec) and lists each problem as a link; below it, search, type and Failing/Disabled filters, and one row per route with status, name and type, public address, destination, enable switch, open link and a menu for edit and delete. An HTTP or TCP route whose port is not meant to answer can be excluded from availability checks, from its warning (“Don’t check this route”) or its menu, and checked again from the menu. It then reads “Not checked” in a neutral style and is left out of the summary, the Failing filter and Discord alerts; an open alert ends without a recovery message. The choice is stored by the control server beside the route snapshot, not in the route, so the edge is not redeployed and rollback stays compatible.
- **Logs:** Filter bar, summary figures and traffic chart, a per-service table, then requests.
- **Security:** Protection status (rule update details and “Check for updates” live on the Protection tab; the status card mentions rules only while updating them fails), blocked traffic over time, targeted services, sources that were stopped, alerts, policy, allowed addresses and audit logs.
- **Services:** Rows grouped by host, with container state, service name, Docker-style `host:internal (protocol)` port mapping and the routes that publish it (or Create route). Search and a with/without route filter. Stale discovery and per-server failures remain visible; the update timestamp is omitted.
- **Domains:** Certificate status, apex-only or apex-plus-wildcard coverage, expiry with days left, last check, the routes using the domain, and last failure.
- **Folders:** Folder paths, inclusion/exclusion rules and the routes using each folder.
- **Settings:** One scrolling page (title and explanation beside each card; Save is enabled once something changed) with admin hostname, shared certificate preferences/email, and passkeys. Core connection is configured in environment; servers and published ports are discovered automatically.

Use Mantine components throughout, with warm neutral surfaces, a deep navy horizontal navigation bar on desktop, restrained teal accents, consistent form spacing and compact readable rows. On phones, use a compact header, a fixed bottom navigation, touch-sized actions and single-column forms. Light and dark themes share the same layout. Main navigation and wizard progress stay fixed while long content scrolls. Runtime theme styles use a fresh CSP nonce per HTML response; inline scripts remain blocked.

### Shared page system

- **Header:** title, a quiet count, and the page's actions on the right; one primary action per page.
- **Toolbar:** search, a segmented choice with counts (a select on phones) and one-tap quick filters. Short lists (Folders, Domains) have none.
- **Lists:** one card with a column header and fixed column tracks, so nothing scrolls sideways; text wraps. Phones drop the header and stack each row: identity and status, facts, then controls.
- **Used by:** lists of routes (Domains, Folders, Services) show a few names and “+N more”, which opens a searchable grid of all of them. A row never grows with the list.
- **Status:** a dot and a word, never color alone. A backend is only called Online when the edge probed it; otherwise a published route is Enabled.
- **Row actions:** the name opens the record; frequent actions (switch, open, check, git pull) stay visible; edit and delete sit in a ⋯ menu. Destructive actions are confirmed with a red button.
- **Empty states:** an icon, what is missing, one sentence and the action that fixes it; filtered-out lists offer Clear filters.

Route creation uses a full-page four-step wizard with review before saving; new routes are saved disabled. Editing shows one page of titled cards (General, Destination, Public address). Wizards show Cancel on the first step and Back on later steps, and return to the page they came from. File patterns and network ranges use editable chips. Folder rules are edited in Folders. Advanced options stay collapsed. Live edits use the same validated activation and rollback as publishing.

### Logs, security and data tables

Each block answers one question: is anything wrong, what, where, who. Nothing is shown twice and no pie or donut charts are used.

- **One filter bar, one row:** period (segmented control; a select on phones), a search box (status code, IP address or URL text), Filter and, for logs, Download. Logs, alerts, audit logs and Security’s “Who was stopped” share it. Services and the one-tap quick filters live in the Filter panel: quick filters as a row at the top, then the fields with icons (Service first) beside one field’s values. Tick to show (several may be ticked), or press the hide icon; typing narrows the list and, for text fields, offers “Show containing” and “Hide containing” (Enter shows). There is no operator menu. The panel is a bottom sheet on phones and works with the arrow keys, Enter and Escape. It stays on screen while scrolling on desktop.
- **Active filters:** a chip each, including a chart-selected interval or a text search; a pressed quick filter is one chip under its own name. Shown values are accent with a check, hidden ones red, struck through, with a ban icon. That icon flips a chip between the two, the chip opens its field’s values, × removes it and Clear all resets. Nothing is reserved for chips when none are active. On wide screens they sit inside the search field, so adding one does not move the page (the field only grows once a line is full). Up to 1000 px the field is too narrow for that, so they take one sideways-scrolling line under the bar: one step of movement, however many there are.
- **Service table order:** every column except Activity (a picture of Requests) sorts both ways. A header button starts in the useful direction (names A to Z, lowest success first, otherwise largest first), a second press flips it, and an arrow and `aria-sort` show the direction. Phones have no header row, so a select and an Ascending/Descending button do the same. The choice is kept like other view state while the page is open.
- **Filter from the data:** every meaningful value in a table is clickable (status, method, host, path, client address, service, event, action, severity, classification, role, generation; in Security also threat, engine and state) and opens a small menu: Show only, Also show, Hide, Copy. Counts in the service table offer “Show these requests”. Hidden values accumulate. Summary figures and detection sources are filters too.
- **Filter model:** `column` holds what is shown and `!column` what is hidden (`{op:'not', value:[…], contains:[…]}`, case-insensitive); both apply. Host and path (without its query) are derived from the request URL. An edge one version behind rejects these during a deployment: the control server then sends what the old edge understands, filters the returned rows itself and says that totals still include hidden values. Earlier saved filters keep working.
- **Rows, not wide grids:** events are grouped by day, identical consecutive events collapse into one expandable row, and errors carry a colored edge. Phones use two or three lines per event; no table scrolls sideways.
- **Detail drawer:** a row opens a side panel (bottom sheet on phones) with every field, "Only this" and "Hide" per value, and the address actions (allow, remove ban).
- **Charts:** requests and errors are two aligned panels with their own scales, never a dual axis. The service table replaces per-outcome charts: volume, trend, success rate and each service's count and share of successful, 4xx and 5xx responses.
- **Sources:** recent decisions are grouped by address, with readable threat names; raw rule names stay in the drawer.
- **Color:** `--ok`, `--warn` and `--bad` are defined per color scheme and always accompanied by a number or label.
- **Loading:** progress is a line fixed to the top of the window and stale content dims. Loading never moves the layout.

## Deployment

Deploy a single Compose project through Komodo on the VPS:

| Container      | Responsibility                                                        | Sensitive access                                    |
| -------------- | --------------------------------------------------------------------- | --------------------------------------------------- |
| `edge`         | NGINX HTTP and stream modules; small internal configuration applier   | Read-only TLS keys; active generated configuration  |
| `control`      | Node API, compiled React interface, SQLite, discovery, route planning | Read-only Komodo service account; application state |
| `certificates` | Certbot with the Cloudflare DNS plugin; renewal scheduler             | Zone-scoped DNS token; writable Certbot state       |
| `files` | Isolated Git pulls and website updates | Writable sites; optional read-only VPS SSH directory; separate IPC socket |

This uses four application containers within one installable stack. Compose creates host mount paths. Each container prepares its own writable mount roots during startup, then permanently drops setup capabilities before running its application. Existing files are never recursively rewritten. There is no separate initialization container. Separating DNS credentials from the public proxy reduces the consequences of a proxy compromise. No Redis, external database, Docker socket, privileged container, host PID namespace, or host firewall editor.

Tailscale stays installed on the hosts. The VPS proxy uses Linux host networking so adding a TCP/UDP listener does not require recreating the container or pre-publishing thousands of Docker ports. It binds only configured ingress addresses, never an implicit `0.0.0.0`/`[::]`. Publish the UI on VPS loopback only, then use Tailscale Serve for private HTTPS on the VPS tailnet name. NGINX public-address listeners and Serve tailnet listeners must not overlap.

Run processes with separate unprivileged identities, read-only root filesystems, limited writable volumes, resource limits, and no-new-privileges. Grant the edge only the low-port binding capability if required. Host networking weakens network isolation: reject unsafe destinations and protect host services with host firewall rules. Pin reviewed image versions/digests and maintain security updates.

## Traffic and discovery

Internet → VPS public IP → NGINX → VPS-local service, or → home Tailscale IP → home service.

The controller talks only to the **home Komodo Core** over Tailscale. Core supplies inventory for both registered servers through their Periphery agents. The UI never contacts Periphery or Docker directly.

At connection time read the Core version, then choose its supported API schema. Current upstream uses `ListServers` and `ListContainers`; older versions use `ListDockerContainers`. Do not assume the current upstream API matches the installed release. Poll every 30 seconds with timeout/backoff and offer manual refresh. Call ListServers with limit 0 so discovery covers all readable servers, not only the default first page. Resolve their Komodo address/external address to literal IPs and determine local-host identity from the edge network interfaces. Normalize server ID, container name/state, container and host ports, bind address, and protocol. Isolate per-server failures. No proxy-managed server mappings or port allowlists.

Use a dedicated account with Read on the two required servers/resources, without Execute, Write, Terminal, Logs, Secrets, or Inspect. Verify that the installed release's list response supplies the necessary published-port metadata. Inspect can expose container environment secrets; missing metadata should produce a manual endpoint field rather than silently requesting broader permission.

Inventory discovery does not mean network discovery. Docker EXPOSE metadata does not establish a reachable port. A home container's bridge IP is not reachable from the VPS by default. Home services must publish the selected host port on the home Tailscale address, with tailnet grants restricted to the VPS. A host-loopback bind is not reachable from a different server. Host-network containers may need a manually entered port.

VPS-local services can publish to VPS loopback, which the host-network edge can reach. Do not publish application backends on the VPS public interface as a side effect of setting up the proxy.

Bind a route to a stable server/resource/service identity and a selected host endpoint. Keep the last applied endpoint if discovery fails; mark its inventory stale. Never delete routes after a missed poll, publish new services automatically, or silently follow a container name reused by an unrelated resource. Endpoint changes become a reviewed route update.

## Route types

### Website

Fields: hostname/domain, service or custom destination, host port, HTTP/HTTPS upstream, optional source CIDR restriction. Show host port (container port) explicitly. Create routes begin as unpublished drafts and create no ingress listener until explicitly published. Default public traffic to HTTPS. Support WebSockets and streaming/SSE; put upload limits and timeouts in advanced settings. Verify upstream HTTPS certificates by default, including the configured upstream server name and private CA where needed.

Select the apex or a subdomain of any configured domain. Store canonical lower-case/IDNA hostnames and validate labels. Reject duplicate hostname/path pairs. Match only configured names; never construct an upstream or redirect hostname from an untrusted Host header.

Redirect routes choose a fixed HTTP(S) URL, status 301 or 302, and an absolute source path. Directory paths match the exact path and its descendants; the longest match wins over a root website or redirect. A root route is optional, with unmatched HTTPS paths returning 404. Incoming query strings and suffixes are not appended to the destination. Group routes for the same hostname into one HTTP/HTTPS server pair. Remove overridden static exact locations so they cannot shadow directory redirects. Enforce redirect CIDRs with a geo check before returning, since NGINX returns run before access-phase allow/deny checks.

### Static website

Static routes may mount at `/` or a directory path, independently of a root route. Prefix approved file URLs with that mount, serve directory indexes with relative assets intact, and keep unmatched paths within the mount at 404. More specific static or redirect routes override their subtree. Apply each static route's CIDRs at its own locations, without inheriting another route's restrictions; shared error documents and assets remain usable across these scopes.

Select a folder beneath the edge's read-only `/sites` mount. Manage shared include/exclude rules and their preview in Folders. Route wizards choose a configured folder. Saving shared rules updates every use atomically; legacy per-use rules remain intact until then. Dotfiles and symlinks are always blocked; NGINX exposes only exact paths recorded during apply, disables symlink following at request time, and never lists directories. New filenames need an explicit rescan; existing exposed file contents update immediately. Folders lists saved folder definitions by path and include/exclude rules. No website discovery, `index.html` requirement, or classification of folder contents is performed. Empty and asset-only folders are valid. Folder scanning uses Linux directory descriptors and no-follow opens to prevent symlink races. Limits bound scan depth, entries and exposed files.

The edge embeds one self-contained error page template. It supplies code-specific copy for 404, 500, 502 and 504 responses; styles and markup are inline, and the original HTTP status is preserved.

### TCP

Fields: ingress IP, comma-separated public ports/ranges, destination IP and optional single-port destination override, optional source CIDR allowlist. A list or range preserves destination port numbers. Raw passthrough is the default. Optional TLS termination is explicit and requires a certificate; application-layer authentication remains the destination's responsibility. Reserve public TCP 80/443 for websites in the initial design.

### UDP / port block

Fields: ingress IP, comma-separated public ports/ranges, destination IP, **preserve destination port**. The shared Ports field accepts `12, 34, 56-78`, rejects duplicates and overlaps, and normalizes order. Legacy start/end values remain supported. Count actual ports across all ranges for listener conflicts and the stream budget. Show the entire resulting mapping before applying it.

Example of generated NGINX configuration, with placeholders replaced by validated addresses:

```nginx
stream {
    server {
        listen PUBLIC_IPV4:50000-50100 udp reuseport;
        proxy_pass HOME_TAILSCALE_IPV4:$server_port;
        proxy_timeout 60s;
    }
}
```

Treat timeout as a service-specific advanced setting. Do not assume one UDP response per request. NGINX maintains UDP session state; this is an application proxy, not transparent packet forwarding. Backends normally see the VPS address. HTTP forwards the client address through sanitized proxy headers. Only enable PROXY protocol for a destination that explicitly supports it.

Validate port bounds, overlaps on the same ingress IP and protocol, reserved management listeners, and safe destination addresses and protected management ports. TCP and UDP can share the same number. Do not let two services claim the same UDP port just because their DNS names differ: ordinary UDP has no HTTP Host routing. Generic raw TCP is likewise routed by IP:port. Large ranges consume listening sockets and file descriptors; enforce a fixed 1,024-port stream budget and verify it under load before raising it.

The stack never changes host/provider firewall policy. During installation open HTTP/HTTPS plus the intended TCP/UDP ingress ranges in both firewalls. The UI can manage listeners using the route wizard without receiving NET_ADMIN. A proxy socket is not proof of end-to-end reachability: distinguish configured, listening, backend reachable, and externally verified. UDP verification needs a protocol-specific probe, not a generic port check.

## DNS and certificates

Cloudflare must host the authoritative DNS for each automated zone; being the registrar alone is insufficient. Point the apex DNS record at the VPS, plus the wildcard record when third-level subdomains are enabled. Add AAAA records only if IPv6 ingress is actually configured and protected. Start with DNS-only records for predictable direct ingress. Cloudflare's ordinary orange-cloud proxy does not carry arbitrary TCP/UDP; those hostnames require DNS-only records or a separate Spectrum setup.

For each domain, issue a separate Let's Encrypt certificate through Certbot DNS-01. Apex-only mode requests only `example.com`; subdomain mode requests both `example.com` and `*.example.com`. Distinct Certbot lineages isolate the two coverage modes, while legacy domains retain wildcard mode. A wildcard does not cover the apex by itself or deeper names such as `a.b.example.com`; those need explicit coverage. Other authoritative DNS providers require a corresponding plugin/token and are outside the Cloudflare-first setup.

Pass Cloudflare API tokens through environment variables to the certificate worker only, restricted to DNS Edit on the required zones. Per-zone overrides are supported. Never use the Global API Key; never place tokens in the browser, logs, exported configuration, or proxy container. Certbot credential INI files are generated privately in RAM-backed temporary storage, mode 0600. Zone-level DNS access remains powerful and must be treated accordingly.

The worker checks for renewal twice daily with jitter using Certbot's renewal eligibility, rather than assuming a fixed certificate lifetime. Persist the full Certbot directory. Use staging for setup tests, allow DNS propagation, prevent concurrent renewals, and retain the current certificate on failure. A successful deploy hook writes a renewal event; the edge verifies the new key/certificate pair and reloads. Expose issuance/renewal failure and approaching expiry in Domains, with an optional existing monitoring integration.

The certificate worker accepts only structured requests for administrator-configured zones. Invoke fixed Certbot arguments without a shell; never execute UI-supplied commands or paths.

## Unknown hosts and errors

For each certificate-covered domain, unmatched HTTP hostnames return the embedded **404**, and unmatched HTTPS hostnames do the same after a successful TLS handshake. Service and static website routes redirect HTTP to their canonical HTTPS name; explicit redirect rules send HTTP and HTTPS directly to the configured URL. Match the apex separately when it is not assigned a website.

For unrelated or certificate-uncovered TLS names, reject the TLS handshake: an HTTP 404 cannot be shown before TLS succeeds. Use a global HTTP default server returning 404 and a rejecting TLS default server. Validate Host/SNI consistency to prevent cross-host routing.

On website routes, the embedded page replaces errors NGINX generates itself: **502** when the backend cannot be reached and **504** on an upstream timeout (status preserved), plus its own 404 and 500 responses. A backend that does answer keeps its response. The exceptions, for statuses 404, 500, 502 and 504 only, are a default error page from nginx, openresty or Apache, and an empty body; those are replaced with the embedded page under the original status. Everything else, including JSON, custom pages and compressed bodies, passes through unchanged.

`edge/error-pages.lua` does this in the header and body filters. It only holds back an uncompressed response of at most 4 KiB that is `text/html` (or has no type) and begins like a default page; streams, large and non-error responses are not buffered. A small held page that turns out to be custom is sent with its bytes intact but chunked, without `Content-Length`. HEAD requests are changed only for a declared `Content-Length: 0`, and an empty chunked body with a non-HTML type is left as sent. Never show host addresses, internal names, stack traces, or reflected unescaped request values. The error pages work when the home server and controller are offline. TCP/UDP cannot display HTML errors.

## Security and safe changes

- UI/API access is tailnet-only, limited to administrator identities by Tailscale grants. Add application passkey authentication through a maintained WebAuthn library, with one-time enrollment, single-use five-minute device links for additional devices, and an offline recovery code. Do not treat forwarded identity headers as sufficient authentication. Use private HTTPS, secure HttpOnly sessions, CSRF/origin checks, session expiry, a restrictive CSP, and no browser-stored API tokens.
- Tailscale grants permit VPS → home only on required backend ports and the Core API; permit home Core → VPS Periphery separately. Replace any broad allow-all grants. Public exposure requires an explicit Publish action showing the hostname or IP:ports. Leave sensitive interfaces such as a torrent Web UI unpublished; administrators can access them directly over Tailscale. The optional public admin hostname uses a fixed loopback upstream and production TLS. A separate Tailscale HTTPS hostname/port remains available without the edge; passkeys and sessions remain scoped to their corresponding hostname/origin.
- Manual upstreams use literal IPs; reject cloud metadata, management ports, unspecified and multicast destinations. Discovered DNS names are resolved to literal endpoints before route creation, preventing live DNS rebinding of an applied route. Treat container labels/names, Core responses, hostnames, imported state, and page text as untrusted.
- The edge applier exposes only a permissioned internal Unix socket and typed routing operations. It validates the schema and destination policy independently, renders fixed templates, and invokes fixed NGINX commands. No arbitrary NGINX directives, uploaded executable templates, shell, file paths, or user-controlled includes.
- Application state and proxy state are separate. Apply serially: validate → render versioned candidate → `nginx -t` → atomic switch → graceful reload → verify new worker/listener state → record applied revision. A successful reload signal alone is not success. Restore the last good revision on failure. Unchanged discovery never reloads the proxy.
- Website traffic continues if the UI or Core is unavailable. In-flight streams may drain on old workers during reload; set and document a finite drain policy rather than promising indefinite connections or immediate revocation. An urgent disable requires terminating affected connections as well as removing the listener.
- Rotate and bound logs; redact cookies, credentials, query strings, and request bodies. Administrative security events use bounded process logs without request bodies or credentials. Keep encrypted backups of route state and certificates, with secrets handled separately. Test restoration.

## BitTorrent boundary

Forward its configured fixed listening TCP and UDP port(s), and configure the client to announce the VPS public endpoint where supported. Access its Web UI separately through Tailscale by default. This design forwards incoming peers; it does not route outbound torrent traffic through the VPS or guarantee that a torrent client never reveals the home's public address. That would require a separately designed egress tunnel and kill switch.

## Delivery and acceptance

Build Node/SQLite control + React UI, NGINX with stream support + typed applier, and a Certbot Cloudflare worker. Deliver one Compose stack, a short setup guide, an environment-variable template, and no default password. Nginx Proxy Manager is an existing baseline for manual management, but its documented setup does not provide this Komodo discovery workflow; the custom work belongs in the controller, not a new forwarding engine.

Before production, verify on the installed Komodo version: inventory/port schema and least-privilege access; home/VPS HTTP and WebSockets; TCP; both endpoints of a UDP range with a real protocol; wildcard/apex and second-zone renewal in ACME staging; 404/500/502/504 semantics; public/private origin isolation and authentication bypass attempts; malicious hostname/config inputs; firewall exposure; failed apply rollback; Core/tailnet outages; restart/backup restore; and sustained UDP session/socket usage. No production security claim is justified by a visual prototype alone.

## Verified references

- [Komodo architecture](https://komo.do/docs/intro), [permissions](https://komo.do/docs/configuration/permissioning), [current container API and historical names](https://github.com/moghtech/komodo/blob/main/client/core/rs/src/api/read/docker.rs).
- [NGINX stream listeners and port ranges](https://nginx.org/en/docs/stream/ngx_stream_core_module.html), [TCP/UDP proxying](https://nginx.org/en/docs/stream/ngx_stream_proxy_module.html).
- [Certbot Cloudflare DNS plugin and scoped token](https://certbot-dns-cloudflare.readthedocs.io/en/stable/), [Let's Encrypt DNS-01](https://letsencrypt.org/docs/challenge-types/).
- [Cloudflare proxy limitations](https://developers.cloudflare.com/dns/proxy-status/limitations/), [Tailscale grants](https://tailscale.com/docs/features/access-control/grants), [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve).
- [Nginx Proxy Manager documented setup](https://nginxproxymanager.com/guide/).

## Configuration ownership

Komodo supplies deployment values (management origin, ingress IPs, website mount, Core URL) and credentials through explicit Compose environment variables. Core URL and credentials are configured in environment. All servers visible to that Core account are discovered automatically. Domains and certificate preferences are managed in the UI and stored in the controller SQLite database. No application config file or operator-managed secret files are mounted. `control` receives only the Core credentials and bootstrap token; `certificates` receives only Cloudflare tokens; `edge` receives no external API credentials. Recreate containers to pick up environment changes. See `.env.example` and README for the complete contract.

Mutable application settings remain in the controller SQLite database. The edge's restart snapshot and settings are also SQLite. A separate sanitized SQLite cache shares only domains and certificate preferences with the read-only certificate worker; the authentication database is never mounted there. Generated NGINX files, website content, ACME material and operational status/request files remain on disk for their respective services. Environment credentials are not persisted in either SQLite database or exposed by the API. Backups include both SQLite state volumes, certificate volumes, website folders and Komodo environment configuration.
