"use client";

/** Marca ou desmarca todas as caixas de seleção com o mesmo nome dentro do formulário. */
export function SelectAll({ name, label }: { name: string; label: string }) {
  return <input type="checkbox" aria-label={label} onChange={(event) => {
    const form = event.currentTarget.form;
    if (!form) return;
    for (const box of Array.from(form.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="${name}"]`))) box.checked = event.currentTarget.checked;
  }}/>;
}
