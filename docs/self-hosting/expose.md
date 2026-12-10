# Expose to the network

After [Install](./install.md), the stack listens on this machine only. Other machines, such as the measurement PC, reach it in one of two ways:

- [Reverse proxy & TLS](#reverse-proxy-and-tls): a proxy on ports 80 and 443 encrypts the traffic. Use it by default.
- [Without a proxy](#without-proxy): open the ports directly, without encryption. Only on a network you trust.

## Reverse proxy & TLS {#reverse-proxy-and-tls}

Run the proxy on the host. [Install Caddy](https://caddyserver.com/docs/install), put one of the layouts below into `/etc/caddy/Caddyfile`, and run `systemctl reload caddy`. Caddy gets certificates automatically once DNS points at the host and ports 80 and 443 are open. Without public DNS, add `tls internal` to each site block, or `tls cert.pem key.pem` with your company's certificate. Clients must then trust the issuing CA.

Check: `curl https://datahub.example.com/health` answers `{"status":"ok"}`.

Set Grafana's public URL in `compose.override.yaml`, next to the secret key, then `docker compose up -d`. It's `https://grafana.example.com` with subdomains and `https://example.com` with a subpath:

```yaml
services:
  grafana:
    environment:
      GF_SERVER_ROOT_URL: "https://grafana.example.com"
```

### Subdomains

Clients that write data use `https://datahub.example.com`:

```caddy
datahub.example.com {
    reverse_proxy localhost:8000
}

grafana.example.com {
    reverse_proxy localhost:3000
}
```

### Subpath

Clients that write data use `https://example.com/datahub`. The "Try it" client of the [interactive API docs](/api/#interactive) doesn't work here.

```caddy
example.com {
    handle_path /datahub/* {
        reverse_proxy localhost:8000
    }
    handle {
        reverse_proxy localhost:3000
    }
}
```

## Without a proxy {#without-proxy}

1. In `compose.override.yaml`, open the server port to the network. Add the `grafana` ports only if browsers on other PCs open Grafana:
   ```yaml
   services:
     grafana:
       ports: !override
         - "0.0.0.0:3000:3000"
     server:
       ports: !override
         - "0.0.0.0:8000:8000"
   ```
2. `docker compose up -d`
3. Docker opens these ports itself, bypassing host firewalls such as ufw ([details](https://docs.docker.com/engine/network/packet-filtering-firewalls/)). To limit access, bind to one interface instead of `0.0.0.0`, e.g. `"192.168.1.10:8000:8000"`.
4. Clients use `http://<server-ip>:8000`. Check: `curl http://<server-ip>:8000/health` answers `{"status":"ok"}`.

> [!WARNING]
> Tokens and data travel unencrypted: anyone on the network can read them.
