# Coliseu PDV

Sistema de frente de caixa e gestão para uma loja, com múltiplos operadores, estoque transacional, pagamentos divididos, financeiro e créditos de jogadores.

## Funcionalidades

- Abertura e fechamento de caixas por operador, fundo inicial, suprimento, sangria e conferência de diferenças.
- Inventário físico transacional, estoque parado e pedidos de compra com comparação entre pedido e NF-e.
- Catálogo TCG com jogo, coleção, idioma, raridade e condição, além de etiquetas EAN-13 internas imprimíveis.
- Permissões por área, 2FA TOTP opcional, auditoria pesquisável, health check e backup versionado de banco e fotos.
- Baixa individual ou em lote, estorno auditado e conciliação bancária por OFX sem duplicar lançamentos importados.
- Contas a pagar e receber geradas automaticamente pelas operações, com parcelas, vencimentos e histórico em modo somente leitura.
- Cadastro de jogadores e extrato imutável de créditos, aceitando saldo positivo ou negativo.
- Crédito do jogador e pagamento futuro no PDV, inclusive combinados com PIX, dinheiro ou cartões.
- Pagamento futuro gera automaticamente conta a receber e aparece no fluxo financeiro.
- Dashboard separa faturamento de vendas do fluxo de caixa realizado, evitando dupla contagem.
- Distribuição automática de NF-e destinadas ao CNPJ por NSU, usando certificado A1 e o Web Service oficial `NFeDistribuicaoDFe`.
- Armazenamento do XML oficial, normalização de cabeçalho/itens/eventos e consulta no painel administrativo.
- Visão fiscal separada entre notas de entrada e saída pela posição do CNPJ da loja, incluindo resumos distribuídos pela SEFAZ.
- Geração de DANFE em PDF com chave de acesso em código de barras e exportação contábil em ZIP, com XMLs organizados e CSV-resumo.
- Importação retroativa de até 100 XMLs de NF-e por lote, com validação do CNPJ, deduplicação e histórico por arquivo.
- Entrada confirmada pelo usuário para os itens de NF-e autorizadas destinadas à loja, incluindo custo médio, quantidade, vínculo por EAN/código do fornecedor e estorno seguro em cancelamentos.
- Menu administrativo responsivo, com barra lateral e grupos recolhíveis.
- Avisos pelo WhatsApp (número da plataforma, via Evolution API): cada venda, resumo do dia, contas a pagar, estoque baixo ou zerado e nota fiscal nova, com os contatos e os avisos escolhidos pelo lojista.

## Desenvolvimento

Requisitos: Node.js 20+ e PostgreSQL 17 (ou Docker).

```bash
cp .env.example .env
docker compose up -d db
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Acesse `http://localhost:3000`. As contas vêm das variáveis `SEED_ADMIN_*` e `SEED_OPERATOR_*` do `.env`.

O seed cria um catálogo demonstrativo de loja TCG com produtos Magic, Pokémon, acessórios, bebidas e snacks. Os custos e preços são fictícios para desenvolvimento e não representam cotação de mercado.

## Verificação

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Os testes de integração usam `TEST_DATABASE_URL` e exigem um banco vazio próprio. O E2E exige migrations e seed aplicados.

## Integração SEFAZ

A integração consulta a distribuição nacional de DF-e, nunca raspa o portal público. O último NSU e o maior NSU são persistidos em `sefaz_sync_states`; documentos brutos, notas normalizadas, itens e eventos ficam em tabelas fiscais próprias.

Configure as variáveis `SEFAZ_*` descritas em `.env.example`. Para desenvolvimento fora do Docker, prefira `SEFAZ_CERTIFICATE_PATH`. No Coolify, cadastre o PFX em Base64 como variável secreta `SEFAZ_CERTIFICATE_BASE64`. A senha também deve ser secreta e o certificado nunca deve ser versionado.

Teste primeiro com `SEFAZ_ENVIRONMENT=homologation`. Para uma consulta pontual:

```bash
npm run sefaz:sync
```

O serviço `sefaz-worker` executa a sincronização automática e respeita o intervalo mínimo de 60 minutos quando não há novos documentos. A tela fica em `/admin/fiscal`.

## Impressão térmica (comprovante de venda)

O PDV imprime o comprovante da venda em impressoras térmicas ESC/POS (por exemplo, a POS-8370 de 80 mm), tanto em caixas Windows quanto Linux. O comprovante não é fiscal e sai com "NÃO É DOCUMENTO FISCAL"; o DANFE da NFC-e pode virar mais um layout quando o sistema emitir NFC-e.

- O servidor monta os bytes ESC/POS (`src/modules/printing`) e grava na fila `print_jobs`. Layout, acentos e largura mudam com o deploy, sem mexer nos caixas.
- No computador onde a impressora está ligada roda o agente `agent/coliseu-print-agent.mjs` (Node.js 20+, sem dependências). Ele abre a conexão para o servidor (long-poll em `/api/print/agent/next`), repassa os bytes à impressora e responde se imprimiu. Por sair do caixa para o servidor, não precisa abrir porta nem dar permissão de "rede local" no navegador.
- Linux: fila do CUPS em modo raw (`lp -o raw`). Windows: spooler em modo RAW (`WritePrinter`, via PowerShell). Também aceita `/dev/usb/lpN` e `tcp://ip:9100`.
- Windows: `npm run agent:build-windows` gera em `agent/dist` (não versionado) o `coliseu-print-agent.exe` (Node SEA, ~85 MB, sem precisar de Node no caixa) e o instalador `coliseu-print-agent-setup-<versão>.exe` (NSIS, ~21 MB). O script baixa uma vez o `node.exe` oficial da mesma versão do Node local, confere o SHA-256, embute o agente com o `postject` e compila `agent/installer.nsi`; o NSIS precisa estar instalado (`sudo apt install nsis` ou nsis.sourceforge.io). Com `-- --server https://...`, o instalador já vem com o endereço preenchido.
- O instalador pede o endereço e o token e confere os dois no servidor (`GET /api/print/agent/hello`, que não mexe na fila), lista as impressoras do Windows, instala em `Arquivos de Programas\Coliseu PDV\Impressao`, grava o `config.json` legível só por administradores e pelo sistema, cria a tarefa do Agendador que liga o agente com o Windows (como sistema, sem janela) e oferece uma página de teste. Reinstalar por cima atualiza e, com o token em branco, mantém o atual. Desinstala por "Aplicativos instalados". Também instala em silêncio: `setup.exe /S /SERVER=https://... /TOKEN=cpa1... /PRINTER="POS-8370"`. O registro fica em `coliseu-print-agent.log`, na pasta do agente.
- Cadastro em **Operação → Impressoras** (`/admin/printers`): gera o token (só o hash fica no banco) e o `config.json` do agente, mostra se o agente está conectado, imprime página de teste e reimprime comprovantes. Cada navegador de caixa escolhe a sua impressora no fim da venda e pode imprimir automaticamente.
- O token do agente leva a loja e a impressora (`cpa1.<loja>.<impressora>.<segredo>`) para o servidor abrir o escopo certo do banco antes de conferir o segredo; as tabelas novas seguem o isolamento por loja (RLS e gatilhos de mesma loja na migration `0021_impressao_termica`).
- Pedidos que o agente não busca em 10 minutos expiram, para o caixa não imprimir uma pilha de cupons antigos ao religar.

Ordem de produção (ver `docs/RUNBOOK_MIGRACAO.md`): primeiro envio só com a migration `0021` e o `schema.ts`, aplicar a migration, depois o envio com o código. Se o código subir antes, o PDV continua vendendo sem impressão, mas a tela de impressoras depende da tabela.

## Avisos pelo WhatsApp

O lojista recebe no WhatsApp, pelo número da plataforma, os avisos que escolher: cada venda, resumo do dia (21h), contas a pagar que vencem hoje e atrasadas (8h), estoque baixo (pelo campo Estoque mínimo do produto), estoque zerado e nota fiscal nova chegada pela SEFAZ.

- O envio é pela Evolution API v2.3.8 (Baileys), que roda no mesmo compose (`evolution-api` e `evolution-db`). O administrador do sistema conecta o número em **Painel do sistema > WhatsApp** com o QR Code; quando o número cai, a página inicial do painel avisa e é por lá que se reconecta. Desconectado, as mensagens esperam até 24 horas e depois expiram.
- O lojista cadastra os contatos em **Configurações > Avisos no WhatsApp** (`/admin/whatsapp`): nome, número, lojas e avisos de cada um. O número é conferido no WhatsApp ao salvar (quando o número da plataforma está conectado) e recebe uma mensagem de confirmação.
- Os fatos ficam em `notification_events`, gravados na mesma transação: gatilhos no banco para venda nova (`sales`) e para o saldo que cai e cruza o mínimo ou zera (`product_stock`, por onde passa toda baixa de estoque), e a sincronização da SEFAZ para notas novas destinadas à loja e emitidas há até 7 dias (importação de XML antigo não avisa). Uma falha ao gravar o fato nunca derruba a venda.
- O `whatsapp-worker` (`npm run whatsapp:worker`, dono do banco) transforma os fatos em mensagens só para quem escolheu aquele aviso e aquela loja (`whatsapp_messages`), monta os avisos diários uma vez por dia (`notification_job_runs`) e envia uma de cada vez, com pausa entre elas. Número sem WhatsApp falha na hora; falha passageira tenta de novo até 5 vezes.
- Cada aviso traz o link "Ver no sistema" (`APP_URL/abrir/<destino>?loja=<loja>`): a rota troca para a loja do aviso e abre a tela certa (a venda, contas a pagar vencidas ou de hoje, estoque baixo ou zerado, a nota). Sem login, passa pelo login e volta para o link. Os destinos são uma lista fechada (`src/modules/whatsapp/links.ts`).
- "Enviar agora" na tela de avisos manda na hora as contas a pagar (hoje e atrasadas) ou as vendas de hoje até o momento, para os contatos que recebem esse aviso; repetir em menos de 5 minutos não duplica.
- Contatos e mensagens são do lojista (RLS por conta); o painel do sistema vê a fila sem o texto das mensagens. Migration `0024_avisos_whatsapp`.
- Desenvolvimento: `docker compose --profile whatsapp up -d evolution-api` sobe a Evolution em `http://localhost:58080`; use `EVOLUTION_API_URL` e `EVOLUTION_API_KEY` no `.env`.

## Backup, restauração e monitoramento

O Compose local e o Compose do Coolify possuem o serviço de manutenção `backup`, que gera um dump PostgreSQL em formato customizado, compacta as fotos e grava checksums em um volume separado. Agende no Coolify a execução diária:

```bash
docker compose --profile maintenance run --rm backup
```

Mantenha também uma cópia externa do volume `backup_storage`. Para restaurar, valide `SHA256SUMS`, execute `pg_restore --clean --if-exists --no-owner` contra um banco vazio e extraia `storage.tar.gz` no volume de fotos. Faça um teste de restauração mensal antes de remover backups antigos.

Configure o monitor HTTP do Coolify para `/api/health`. O endpoint verifica banco, escrita no storage, espaço livre e informa o último estado da SEFAZ. Recomenda-se alertar para HTTP diferente de 200, uso de disco, reinícios dos containers e ausência do backup diário.

Na mesma tela, administradores podem importar notas antigas selecionando vários arquivos `.xml`. Cada arquivo pode ter até 5 MB e o lote até 50 MB. A importação aceita NF-e completa (`NFe`/`nfeProc`) pertencente ao CNPJ configurado, preserva o XML original e não altera o último NSU da integração.

Notas completas, autorizadas e destinadas ao CNPJ da loja geram automaticamente as contas a pagar das duplicatas, mas não alteram o estoque durante a importação. Na tela da nota, o botão de entrada confirma o recebimento físico e só então atualiza quantidades e custo médio. O produto é localizado pelo mapeamento do fornecedor, EAN, SKU ou nome exato; quando não existe, é criado inativo e deve ter preço/cadastro revisados antes da ativação no PDV. A chave única por item fiscal torna a operação idempotente e impede que uma segunda confirmação some o mesmo item novamente.

## Produção com Docker

Defina `POSTGRES_PASSWORD` e senhas de seed fortes. Depois:

```bash
docker compose build
docker compose up -d
docker compose run --rm migrate npm run db:seed
```

O PostgreSQL e as fotos usam volumes persistentes. Mantenha backup dos volumes `postgres_data` e `product_storage`, publique a aplicação atrás de HTTPS e não exponha a porta do banco fora de uma rede confiável.

Para reiniciar excepcionalmente todos os dados operacionais em produção, use o terminal do container da aplicação. O comando exclui produtos e suas fotos, pedidos de compra, inventários, sessões de caixa, importações bancárias, mapeamentos de fornecedores, vendas, pagamentos, movimentações de estoque, contas financeiras, movimentos e saldos de crédito dos jogadores e notas/documentos fiscais. Usuários, sessões de autenticação, categorias, unidades, formas de pagamento, jogadores, fornecedores, cadastros de caixa, auditoria, configuração SEFAZ e o último NSU são preservados.

Esta operação é irreversível. Faça backup do PostgreSQL e do volume de fotos antes de executá-la. No terminal do container `app`, rode diretamente o script (a imagem standalone não expõe os scripts do npm):

```bash
CONFIRM_PRODUCTION_RESET=ZERAR_DADOS_OPERACIONAIS node /app/scripts/reset-import-data.mjs
```

Em um checkout local, o equivalente é `CONFIRM_PRODUCTION_RESET=ZERAR_DADOS_OPERACIONAIS npm run db:reset-operational-data`.

### Coolify

Para produção no Coolify, use `docker-compose.coolify.yml` e siga o checklist completo em [DEPLOY_COOLIFY.md](./DEPLOY_COOLIFY.md). O Compose de produção não publica o banco, executa migrations antes da aplicação, possui health check e oferece bootstrap controlado do seed inicial.

## Decisões

- Valores monetários são inteiros em centavos; percentuais usam pontos-base.
- Estoque só muda por serviço transacional e toda mudança cria histórico.
- Checkout bloqueia produtos em ordem determinística com `FOR UPDATE`.
- Itens guardam preço, custo e identidade do produto no momento da venda.
- Cancelamento é integral, preserva pagamentos e devolve estoque.
- Fotos ficam no storage local por adaptador; a chave persistida permite migração futura para S3/MinIO.
