# Coliseon Gestão PDV — versão 1.2.0

Esta versão junta tudo o que foi feito desde a 1.1.0 (multi-loja): o dia a dia do caixa ficou mais rápido, a entrada de notas ficou mais segura e o painel ficou mais fácil de acompanhar. Abaixo, o que mudou e como usar, em linguagem de loja.

---

## Destaques desta versão

### 1. Menu lateral do jeito da sua loja
O administrador da loja escolhe o que aparece no menu lateral. Quem não usa Etiquetas, Impressoras ou Inventários pode tirar esses atalhos e deixar o menu só com o que a equipe usa de verdade.

- Onde: **Configurações → Menu lateral**.
- Cada loja tem o seu menu. Trocar de loja no seletor mostra o menu daquela loja.
- Esconder um atalho **não bloqueia** a tela. Quem tem permissão ainda abre o endereço direto. Para impedir o acesso, continue usando as permissões em **Usuários**.
- O próprio atalho do menu e a **Minha segurança** nunca saem, para ninguém ficar sem acesso.
- O botão **Restaurar menu completo** devolve tudo ao padrão. Toda mudança fica registrada na auditoria.

### 2. Entrada da nota: ativar o produto e já dar o preço de venda
Na conferência de recebimento da nota fiscal, cada item agora tem:

- **Preço de venda (R$)**, para digitar na hora, com o custo da nota e a margem aparecendo ao lado;
- **Entra ativo**, para o produto já ficar disponível no PDV, ou ficar inativo até alguém revisar;
- os botões **Ativar todos** e **Deixar todos inativos**, para notas grandes.

Produto novo continua começando inativo. Produto que já existe no catálogo mostra o preço e a situação de hoje, e só muda o que você alterar. Não dá para ativar um produto sem preço de venda. Cada ajuste de preço ou de situação feito na entrada vai para a auditoria, com o antes e o depois.

### 3. Confirmar lançamento da nota: nada de duplicata que não existe no "a pagar"
Alguns fornecedores mandam **duas notas** para a mesma compra: a de venda e a de transporte. As duas trazem duplicatas, e antes as duas iam sozinhas para o contas a pagar, deixando valores que não existem.

Agora a nota importada (por XML ou pela SEFAZ) fica **aguardando a confirmação do lançamento**:

- Na nota, o painel **Duplicatas / contas a pagar** mostra as parcelas do XML e o total. Confira e clique em **Confirmar lançamento**. Só então elas entram no contas a pagar.
- Para a nota que não deve ir para o a pagar (por exemplo, o transporte cujo valor já está na nota de venda), use **Não lançar no a pagar** e escreva o motivo. Dá para confirmar depois, se mudar de ideia.
- A lista de **Notas fiscais** ganhou a coluna **Lançamento** e o filtro **Aguardando confirmação**. O **Financeiro** avisa quando há notas esperando.
- Notas que já estavam no contas a pagar continuam lançadas, sem nenhuma ação.
- Quem confirmou ou não lançou, e quando, fica registrado.

### 4. Produtos vendidos: o que mais saiu, quanto deu de lucro e a margem
Em **Vendas**, a nova aba **Produtos vendidos** (também acessível por um botão na tela de Produtos) mostra o ranking de produtos no período que você escolher:

- quantidade vendida, número de vendas e faturamento, já com os descontos;
- **custo, lucro e margem** de cada produto (o custo é o que o produto custava no momento da venda);
- ordenação por **mais vendidos, maior faturamento, maior lucro ou maior margem**;
- filtros por período, operador, forma de pagamento e nome ou SKU do produto.

Só entram vendas confirmadas; vendas canceladas ficam de fora. Lucro, custo e margem aparecem para o administrador. O operador vê as quantidades e o faturamento das próprias vendas.

### 5. Desconto em dinheiro no PDV, com desconto forçado auditado
No carrinho, cada item agora tem um seletor **% / R$**. Dá para dar o desconto em porcentagem ou direto em reais.

- O operador pode dar desconto **mesmo em produto sem desconto cadastrado**. Passando do máximo do produto, o PDV avisa na hora que é um **desconto forçado** e que ele fica registrado na auditoria.
- Cada desconto forçado gera um registro **SALE_DISCOUNT_FORCED** na **Auditoria**, com a venda, o operador, o produto, o valor, o limite do produto e se foi informado em dinheiro ou em porcentagem.
- Na lista de **Vendas** aparece a marca "Desconto forçado", e o detalhe da venda mostra qual item foi.
- Descontos dentro do limite do produto continuam normais, sem aviso.

---

## Também nesta versão (publicado desde a 1.1.0)

### Comandas pelo celular
- O cliente lê o **QR Code da comanda**, entra e faz os pedidos pelo celular. O pedido cai na conta da comanda.
- No balcão, a comanda aberta recebe os produtos que o operador ler. A conta é cobrada no PDV e a venda fecha a comanda.
- A comanda é lida pelo **número de quatro dígitos** (por exemplo 0010).
- **Histórico de comandas** (em Comandas): todos os atendimentos, com cliente, horários, itens, total e quem cobrou, com filtros por cliente, comanda, período e situação.
- A **auditoria das comandas** guarda quem acessou e pediu, com os cuidados de privacidade e a conferência de localização da loja.

### PDV mais rápido
- **Leitor de código de barras (pistola)**: ler o produto o lança no carrinho sem precisar clicar. O código de barras pode ser vinculado no cadastro do produto.
- Ao ler o cartão da comanda, os **itens dela aparecem em "Itens da venda"** e cada produto lido entra na conta da comanda. Se o caixa ficar parado, volta sozinho para a venda comum.
- Na tela da comanda, o **Lançar item** aceita o código ou o SKU digitado ou lido pela pistola, com Enter, sem precisar clicar no produto da lista.
- **Impressão do comprovante** em impressora térmica, com o agente de impressão para Windows.

### Estoque e catálogo
- **Premiações**: baixa de estoque para brindes e prêmios, sem venda e sem financeiro, com histórico e auditoria.
- **Busca por código de barras** no Estoque, no Inventário e nas Notas fiscais (por código de barras e por nome).
- **Produtos por loja**: cada loja tem os seus produtos e o seu saldo.

### Gestão
- **Acesso guiado** e **Primeiros passos** para o lojista novo configurar o sistema.
- **Resumo por loja** no dashboard, **painel do administrador do sistema** e **cliente de demonstração**.
- **Código de verificação em dois passos (2FA)** como segunda etapa do login.

---

## Para quem cuida do servidor

1. Esta versão tem a **migration 0023** (menu por loja, confirmação do lançamento da nota e desconto forçado). Faça o backup e aplique com `node scripts/migrate.mjs --apply` no terminal do app. Enquanto ela não for aplicada, o painel avisa que há migrations pendentes.
2. Se a **0022** (premiações) ainda não foi aplicada, aplique as duas na mesma rodada. O roteiro está em `docs/RUNBOOK_MIGRACAO.md`.
3. A migration marca como **lançadas** as notas que já tinham conta a pagar. As demais notas não mudam.
4. A partir desta versão **as duplicatas da NF-e não entram mais sozinhas no contas a pagar**: alguém precisa confirmar o lançamento na nota.
5. Mudanças que **não** mudam dados: o PDV passa a mandar o desconto em dinheiro e o aviso de desconto forçado. O código antigo do PDV (aba aberta antes da atualização) continua funcionando.
