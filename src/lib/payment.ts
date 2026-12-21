/** Valor recebido em dinheiro enviado ao servidor. Com o campo "Valor recebido" vazio, vale o valor cobrado em dinheiro (sem troco): mandar 0 era recusado. */
export function cashReceivedCents(appliedCents: number, typedReceivedCents: number | null) {
  return typedReceivedCents && typedReceivedCents > 0 ? typedReceivedCents : appliedCents;
}
