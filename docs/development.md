# Desenvolvimento, Testes e Operação

## 1. Pré-requisitos

| Ferramenta | Requisito |
|---|---|
| **Node.js + npm** | Node LTS (lockfile versionado em `package-lock.json`) |
| **Rust + Cargo** | Toolchain estável (lockfile versionado em `Cargo.lock`) |
| **Alvo Wasm** | `rustup target add wasm32-unknown-unknown` |
| **worker-build** | `cargo install worker-build` (usado no build customizado do Wrangler) |
| **Wrangler** | Instalado localmente em `devDependencies` (`npx wrangler`) |
| **cloudflared** *(opcional)* | Necessário apenas para `npm run dev:iphone` (túnel HTTPS local sem deploy) |

---

## 2. Estrutura do Projeto

```text
ballninja/
├── backend/                  # Worker Rust + Durable Objects (workers-rs)
│   ├── Cargo.toml
│   └── src/
│       ├── domain/           # Regras puras testáveis nativamente (protocol, room, queue)
│       ├── infra/            # Adaptadores Cloudflare/Wasm (env, http, sockets, DOs)
│       ├── handlers.rs       # Rotas HTTP/WS /api/*
│       └── lib.rs            # Entrypoint #[event(fetch)], SPA fallback estrito e 5 testes nativos
├── frontend/                 # React 19 + Vite 8 + TypeScript estrito
│   ├── index.html            # Abertura única (#boot-screen) + fallback HTML sem React após 8 s
│   ├── public/               # _headers (CSP estrita com worker-src 'self'), boot.css e favicon.svg
│   └── src/
│       ├── assets/           # motion-emblem.png (512x512 alfa real)
│       ├── core/             # protocol.ts, quaternion.ts
│       ├── game/             # input.ts, hitTest.ts, simulation.ts, render2d.ts, audio.ts
│       ├── lib/doodle-qr/    # Gerador/validador artístico local + Web Worker dedicado (qr.worker.ts)
│       ├── lib/liquid-glass/ # Primitivos leves Liquid Glass (drop-in CSP-safe)
│       ├── services/         # sensors, transport, hostRuntime, hostSession, controllerSession
│       ├── routes.ts         # Split por rota + prewarm paralelo da sessão do computador
│       └── ui/               # ComputerView, ControllerView, GameStage, AmbientSkyCanvas, PairingCard, CodeInput6, QrCameraScanner
├── docs/                     # Documentação técnica formal
├── scripts/                  # dev-iphone.mjs e preview-iphone.mjs (túnel HTTPS local)
├── biome.json                # Lint e formatação estrita do frontend
├── package.json              # Scripts de verificação e dependências do frontend
└── wrangler.jsonc            # Configuração Workers Free, Static Assets, DOs e Rate Limits
```

---

## 3. Comandos Principais

| Comando | O que executa |
|---|---|
| `npm run check` | Pipeline completo: `biome check` → `tsc --noEmit` → `vite build` → `cargo clippy --all-targets -- -D warnings` → `cargo test --locked` → `wrangler deploy --dry-run`. |
| `npm run dev:iphone` | **Edição ao vivo (HMR) no celular sem deploy:** sobe Vite HMR (`127.0.0.1:8787`) com proxy `/api` HTTP+WS para `wrangler dev` (`127.0.0.1:8788`) e expõe túnel HTTPS temporário (`https://*.trycloudflare.com`). |
| `npm run preview:iphone` | **Preview compilado em HTTPS na mesma origem:** executa `npm run build:web`, sobe `wrangler dev` servindo `frontend/dist` + `/api/*` + `_headers` CSP e abre Quick Tunnel aguardando propagação DNS. |
| `npm run dev` | Sobe o Worker Rust + Static Assets localmente via `wrangler dev` (`http://127.0.0.1:8787`). |
| `npm run dev:web` | Servidor de desenvolvimento Vite apenas do frontend. |
| `npm run test:rust` | Executa os 5 testes nativos do domínio e roteamento em Rust (`cargo test --locked`). |
| `npm run format:web` | Formata `frontend/src` conforme `biome.json`. |

---

## 4. Testes Nativos de Backend

Mantidos em `backend/src/lib.rs`, cobrindo as invariantes críticas do domínio sem dependência do runtime Wasm:

1. **`pairing_single_invite_requires_confirmation_and_blocks_reuse`** — garante que um convite autoriza um único par, bloqueia poses antes da confirmação, rejeita código incorreto, permite reenvio, valida código correto e impede reutilização do convite.
2. **`isolation_room_a_pose_relays_only_to_authorized_room_a_host`** — garante que pacotes binários da sala A só são aceitos e encaminhados ao host autorizado da sala A, sendo rejeitados na sala B.
3. **`queue_releasing_a_promotes_b_once_and_moves_c_to_first`** — garante que liberar a vaga ocupada por A promove B uma única vez, coloca C em 1º na fila e ignora liberações duplicadas de A.
4. **`trigger_sequence_round_trips_with_legacy_and_current_clients`** — garante serialização e compatibilidade do campo `seq` em `ClientMessage::Trigger` / `ServerMessage::Trigger` (clientes atuais e legados).
5. **`spa_fallback_only_allows_known_html_routes`** — garante que o fallback HTML atende apenas `/`, `/c`, `/c/` e `/control`, retornando `404 text/plain` para módulos ausentes em `/assets/*`.

---

## 5. Variáveis de Configuração (`wrangler.jsonc`)

| Variável | Padrão | Descrição |
|---|---:|---|
| `INVITE_TTL_MS` | `120000` | Validade do QR Code de convite (2 minutos). |
| `PAIR_CONFIRM_TTL_MS` | `90000` | Prazo para digitar o código de 6 dígitos (90 segundos). |
| `WS_AUTH_TTL_MS` | `5000` | Prazo máximo para a primeira mensagem de autenticação no WebSocket. |
| `MAX_ACTIVE_RELAYS` | `5` | Número máximo de salas simultâneas em retransmissão WSS. |
| `MAX_WAITING_ROOMS` | `20` | Capacidade máxima da fila FIFO de espera da retransmissão. |
| `RELAY_TURN_LIMIT_MS` | `300000` | Limite de turno (5 min) aplicado somente quando há salas esperando. |
| `RELAY_TURN_WARN_MS` | `30000` | Antecedência do aviso de fim de turno (30 s). |
| `RELAY_POSE_RATE_HZ` | `20` | Frequência nominal aceita no relay WSS. |
| `RELAY_POSE_BURST` | `15` | Tolerância a rajadas curtas no balde de tokens do relay. |

---

## 6. Deploy Automático e Manual (Cloudflare Workers Free)

### Automático via GitHub Actions (recomendado)

O workflow `.github/workflows/deploy.yml` mantém a produção sincronizada com a branch `main` sem duplicar deploys:

- Dispara em `push` para `main` **somente** quando há mudança em código/build (`frontend/**`, `backend/**`, `wrangler.jsonc`, `package*.json`, `Cargo.*`) — alterações em `README.md` ou `docs/**` não consomem build nem disparam requisições à Cloudflare.
- Cancela execuções obsoletas automaticamente (`concurrency.cancel-in-progress: true`).
- Executa `lint:web`, `typecheck`, `test:rust` e `build:web` antes de publicar com `npx wrangler deploy`.
- Requer apenas os secrets `CLOUDFLARE_API_TOKEN` (template **Edit Cloudflare Workers**) e `CLOUDFLARE_ACCOUNT_ID` em **Settings → Secrets and variables → Actions** no GitHub.
- Não ative o Cloudflare Workers Builds ao mesmo tempo neste repositório para evitar deploys duplicados.

### Deploy manual (fallback local)

1. Confirme a conta ativa (`npx wrangler whoami`) e o plano Workers Free (migrações `new_sqlite_classes` compatíveis com Free, sem serviços pagos ou TURN pago).
2. Execute `npm run check` e confirme zero avisos/erros.
3. Faça o deploy manual com `npx wrangler deploy`.
4. Verifique em produção:
   - `GET /` retorna `200` com cabeçalhos de segurança (`CSP`, `Permissions-Policy`) e `<title>BallNinja</title>`.
   - `GET /favicon.svg` retorna `200` (`image/svg+xml`).
   - `GET /api/status` retorna `200` `{ "ok": true, "app": "ballninja" }` com `Cache-Control: no-store`.
   - Rotas `/api/*` inexistentes retornam JSON `404` (nunca HTML).
