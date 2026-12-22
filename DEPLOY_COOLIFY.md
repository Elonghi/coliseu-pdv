# Deploy no Coolify

Este projeto usa um stack Docker Compose com aplicação Next.js, migration de execução única, PostgreSQL e três volumes persistentes.

## 1. Criar o recurso

1. No projeto/ambiente do Coolify, escolha **New Resource** e conecte o repositório Git.
2. Selecione **Docker Compose** como Build Pack.
3. Use `/` como Base Directory e `/docker-compose.coolify.yml` como Docker Compose Location.
4. Não habilite Raw Compose Deployment. Mantenha a injeção de build args habilitada.

## 2. Variáveis

O Coolify gera e persiste automaticamente `SERVICE_PASSWORD_64_POSTGRES` e `SERVICE_REALBASE64_32_NEXT_SERVER_ACTIONS`. A primeira protege o PostgreSQL; a segunda fornece os 32 bytes em Base64 usados para criptografar Server Actions.

Cadastre antes do primeiro deploy:

- `APP_URL=https://pdv.seu-dominio.com.br`, usando o domínio público definitivo sem barra no final. Essa URL também é usada na prévia de compartilhamento do WhatsApp.
- `REMEMBER_SESSION_TTL_DAYS=30` define por quantos dias a opção “Manter conectado” permanece válida.
- `SEED_ON_DEPLOY=true` apenas no primeiro deploy.
- `SEED_ADMIN_EMAIL` e `SEED_OPERATOR_EMAIL`.
- `SEED_ADMIN_PASSWORD` e `SEED_OPERATOR_PASSWORD`, ambas com pelo menos 12 caracteres.
- `SESSION_TTL_HOURS=12`, ou o tempo de sessão desejado.
- `TOTP_ENCRYPTION_KEY` com uma chave longa e aleatória; mantenha o mesmo valor em todos os redeploys para não invalidar os segredos 2FA.
- `COMANDA_LINK_SECRET` com outra chave longa e aleatória: assina os links dos QR Codes das comandas. Mantenha o mesmo valor depois de imprimir os QR Codes (trocar invalida todos). Sem ela vale a `TOTP_ENCRYPTION_KEY`, mas aí trocar a chave do 2FA também invalidaria os QR impressos.
- `TRUSTED_PROXY_HOPS=1` (Coolify/Traefik): quantos proxies de confiança ficam na frente do app. Define qual IP a auditoria das comandas grava; com um serviço como o Cloudflare na frente, use 2. Os QR Codes e a localização do cliente exigem HTTPS.
- `HEALTH_MIN_STORAGE_FREE_PERCENT=10` e `BACKUP_RETENTION_DAYS=14`, ou os limites operacionais desejados.

Para habilitar a distribuição de notas fiscais, cadastre como segredos:

- `SEFAZ_ENABLED=true`
- `SEFAZ_ENVIRONMENT=production` — use `homologation` nos testes iniciais.
- `SEFAZ_CNPJ` com os 14 caracteres do estabelecimento consultado.
- `SEFAZ_UF_CODE` com o código IBGE da UF, por exemplo `35` para São Paulo.
- `SEFAZ_CERTIFICATE_BASE64` com o conteúdo integral do arquivo A1 `.pfx/.p12` convertido para Base64 em uma única linha.
- `SEFAZ_CERTIFICATE_PASSWORD` com a senha do A1.
- `SEFAZ_SYNC_INTERVAL_MINUTES=60` e `SEFAZ_MAX_BATCHES_PER_SYNC=20`.

Não coloque o PFX ou sua senha no Git. O serviço `sefaz-worker` não publica portas e compartilha somente o banco com a aplicação. O controle por NSU evita consultas concorrentes e bloqueios por consumo indevido.

Avisos pelo WhatsApp: a Evolution API (`evolution-api`, imagem fixa `evoapicloud/evolution-api:v2.3.8`, com o banco próprio `evolution-db`) e o `whatsapp-worker` sobem no mesmo compose, sem variável obrigatória. O Coolify gera a chave `SERVICE_PASSWORD_64_EVOLUTION` (usada pelo app, pelo worker e pela Evolution) e a senha `SERVICE_PASSWORD_64_EVOLUTIONDB`. A Evolution não publica porta nem precisa de domínio: só o app e o worker falam com ela pela rede interna. Opcionais: `EVOLUTION_INSTANCE` (padrão `coliseu-pdv`), `WHATSAPP_PAYABLES_HOUR` (padrão 8) e `WHATSAPP_SUMMARY_HOUR` (padrão 21), no fuso de São Paulo. Não troque a imagem por `latest`: a partir da 2.4 a Evolution exige ativação de licença.

Após o primeiro deploy bem-sucedido, altere `SEED_ON_DEPLOY` para `false` e faça novo deploy. Assim, senhas e dados demonstrativos não são redefinidos. Atenção: o deploy **não aplica migrations**; veja `docs/RUNBOOK_MIGRACAO.md`.

## 3. Acesso direto pelo IP

O Compose publica a aplicação em `0.0.0.0:${APP_PORT:-3000}`. Para acessar sem domínio, configure:

- `APP_PORT=3000`
- `SESSION_COOKIE_SECURE=false`

Libere a porta TCP 3000 no firewall da VPS/provedor e acesse `http://IP_PUBLICO_DA_VPS:3000`. Se a porta 3000 já estiver ocupada, use outra em `APP_PORT`, por exemplo `3001`, e acesse essa porta.

Esse modo trafega credenciais e dados sem TLS e deve ser apenas temporário. O PostgreSQL continua sem porta pública.

## 4. Domínio e HTTPS

No componente `app`, configure o domínio como `https://pdv.seu-dominio.com:3000`. O sufixo indica ao proxy do Coolify a porta interna; usuários continuam acessando HTTPS normalmente.

Ao migrar para HTTPS, defina `SESSION_COOKIE_SECURE=true` e remova a publicação de `ports` do serviço `app` para voltar a aceitar acesso somente pelo proxy.

## 5. Persistência e backups

- `postgres_data`: dados do PostgreSQL.
- `product_storage`: fotos dos produtos.
- `backup_storage`: dumps do PostgreSQL, fotos compactadas e checksums.

Agende diariamente `docker compose -f docker-compose.coolify.yml --profile maintenance run --rm backup` e copie o conteúdo de `backup_storage` para armazenamento externo. Um volume persistente evita perda em um redeploy, mas não substitui backup. Valide os checksums e faça ao menos um teste real de restauração por mês.

## 6. Verificação pós-deploy

1. Confirme que `db`, `app` e `sefaz-worker` estão saudáveis. O `migrate` não roda no deploy: se o código novo tem migration, aplique-a antes, conforme `docs/RUNBOOK_MIGRACAO.md`.
2. Acesse `/api/health`; deve retornar `status: ok` e `database: ok`.
3. Entre com o administrador configurado no seed.
4. Faça uma venda de teste, confirme a baixa de estoque e o dashboard.
5. Troque `SEED_ON_DEPLOY` para `false` imediatamente após o bootstrap.
6. Em **Notas fiscais**, confirme ambiente, CNPJ, último NSU e a resposta da primeira sincronização.
7. Em **Painel do sistema > WhatsApp**, clique em *Conectar (gerar QR Code)* e leia o QR com o WhatsApp do número da plataforma (Aparelhos conectados). O selo fica verde e a página inicial do painel mostra "WhatsApp da plataforma: conectado". Se o número cair, é por essa mesma tela que se conecta de novo.

## Rollback e operação

- Não altere a versão principal do PostgreSQL sem backup e procedimento de upgrade.
- Não apague os volumes ao recriar componentes.
- Deploys não aplicam migrations (o serviço `migrate` fica no perfil `maintenance`). Aplique-as manualmente, com backup, antes de subir código que dependa delas.
- Se o health check falhar, confira primeiro os logs de `db` e `app` e se há migration pendente.
