/* Telefone para o WhatsApp: só dígitos, com o código do país. Sem o código, entende-se Brasil (55).
 *   "(11) 98765-4321" → "5511987654321"   "+55 11 98765-4321" → "5511987654321"   "+1 415 555 0100" → "14155550100" */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  const international = trimmed.startsWith("+") || trimmed.startsWith("00");
  if (!international) {
    // Sem "+", é número brasileiro: DDD (2) + 8 ou 9 dígitos, com ou sem o 55 na frente. Outro país precisa do "+".
    digits = digits.replace(/^0+/, "");
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
    else if (!digits.startsWith("55")) return null;
  }
  if (digits.startsWith("55") && digits.length !== 12 && digits.length !== 13) return null;
  return /^[0-9]{10,15}$/.test(digits) ? digits : null;
}

/** Exibição amigável: +55 (11) 98765-4321. */
export function formatPhone(phone: string) {
  const match = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(phone);
  return match ? `+55 (${match[1]}) ${match[2]}-${match[3]}` : `+${phone}`;
}
