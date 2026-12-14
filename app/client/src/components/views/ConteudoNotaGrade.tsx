/**
 * Miolo do cartão de nota na grade e no board: etiqueta de revisão, título e a descrição que some em degradê.
 * A grade tem proporção fixa (4:5), então a descrição sempre ocupa o espaço todo; o board (`flexivel`) acompanha o
 * tamanho do texto até `LINHAS_MAXIMAS`, que é a quantidade que cabe na grade.
 */
export const LINHAS_MAXIMAS = 9;
const DEGRADE = "[mask-image:linear-gradient(to_bottom,black_72%,transparent)]";

export function ConteudoNotaGrade({ titulo, preview, revisada, mostrarRevisao = true, flexivel = false, estreita = false, comCapa = false }: { titulo: string; preview: string; revisada: boolean; mostrarRevisao?: boolean; flexivel?: boolean; estreita?: boolean; comCapa?: boolean }) {
  // No board só esmaece quando o texto é longo o bastante para ser cortado.
  // Nas duas colunas do celular o cartão acompanha o texto até ~335px; com capa sobram menos linhas.
  const linhas = estreita ? (comCapa ? 6 : 11) : LINHAS_MAXIMAS;
  const automatico = flexivel || estreita;
  const esmaece = !automatico || preview.length > (estreita ? 18 : 40) * linhas;
  return (
    <>
      {mostrarRevisao && <span className="flex h-6 shrink-0 items-center pr-8">
        {mostrarRevisao && <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${revisada ? "border-success/40 bg-success/15 text-success" : "border-cyan/40 bg-cyan/15 text-cyan"}`}>{revisada ? "Revisada" : "Não revisada"}</span>}
      </span>}
      <span className={`line-clamp-2 shrink-0 break-words ${mostrarRevisao ? "" : "pr-7"} font-body text-[16px] font-bold leading-[1.25] tracking-tight text-[rgb(var(--ecos-text-primary-rgb))]`}>{titulo || "Sem título"}</span>
      {preview && (
        <span lang="pt-BR" className={`block min-h-0 ${automatico ? "" : "flex-1"} overflow-hidden break-words text-left text-[13px] leading-[1.45] text-text-muted/90 ${esmaece ? DEGRADE : ""}`}
          style={automatico ? { display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: linhas } : undefined}>{preview}</span>
      )}
    </>
  );
}

/** Grade no celular: duas colunas de alturas livres, alternando os itens para manter a ordem de leitura. */
export function ColunasGrade({ filhos }: { filhos: React.ReactNode[] }) {
  return (
    <div className="grid grid-cols-2 items-start gap-3.5">
      {[0, 1].map((coluna) => <div key={coluna} className="flex min-w-0 flex-col gap-3.5">{filhos.filter((_, i) => i % 2 === coluna)}</div>)}
    </div>
  );
}
