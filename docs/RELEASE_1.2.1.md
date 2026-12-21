# Coliseon Gestão PDV — versão 1.2.1

## Correção
- **Pagamento em dinheiro no PDV.** Ao informar um valor em "Dinheiro" e deixar o campo "Valor recebido" vazio, a venda dava erro. Agora o vazio vale o próprio valor cobrado (sem troco). Se o cliente deu mais, digite em "Valor recebido" e o troco é calculado.

## Novidades
- **Abrir em boosters direto na entrada da nota.** Na conferência de recebimento, os itens que são caixa ou display fechado ganham "Abrir em boosters ao dar entrada": informe quantos boosters vêm por unidade, o nome e o preço do booster. O que chegou sai do estoque e vira boosters avulsos na mesma hora. Se a abertura der erro, a entrada fica gravada e o aviso diz para abrir pelo Estoque.
- **Preço em lote em Produtos.** Marque vários produtos (ou todos da página), digite o preço de venda e clique em "Aplicar aos selecionados". Também dá para ativar ou inativar o grupo. Cada produto alterado fica na auditoria com o antes e o depois.
- **Excluir cadastro de jogador provisório.** Em Jogadores, os cadastros criados pela comanda ganham a marca "Provisório" e o botão Excluir. O histórico das comandas dele continua, como "Cliente excluído". Não exclui quem está com comanda aberta, saldo, crédito usado ou conta financeira. Fica registrado na auditoria.

Sem migration nesta versão.
