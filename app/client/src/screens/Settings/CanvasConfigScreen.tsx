import { ArrowUpRight, Blend, FolderTree, Grid3x3, Layers, LayoutGrid, Link2, Magnet, RotateCcw, Sparkles, Spline, Sun, Unlink, Workflow, Waypoints } from "lucide-react";

import { Toggle } from "@/components/common/Toggle";
import type { TipoArestaCanvas, TipoNoCanvas } from "@/components/canvas/tipos";
import { LIMITES_CANVAS as L, usePreferenciasCanvas } from "@/lib/preferencias-canvas";
import { Deslizante } from "@/screens/Grafico/controles";
import { Cabecalho, Linha, Secao, Segmentado } from "./campos-config";

const TIPOS: { tipo: TipoNoCanvas; rotulo: string; descricao: string }[] = [
  { tipo: "nota", rotulo: "Notas", descricao: "Cartões de nota." },
  { tipo: "tarefa", rotulo: "Tarefas", descricao: "Cartões de tarefa; concluídas aparecem riscadas." },
  { tipo: "tag", rotulo: "Tags", descricao: "Uma pílula por tag, ligada aos itens que a usam." },
  { tipo: "arquivo", rotulo: "Arquivos", descricao: "PDFs, imagens e outros arquivos da árvore, e anexos de notas e tarefas." },
  { tipo: "evento", rotulo: "Eventos", descricao: "Eventos ligados a notas e tarefas." },
];
const ARESTAS: { tipo: TipoArestaCanvas; rotulo: string; descricao: string }[] = [
  { tipo: "wikilink", rotulo: "Menções", descricao: "Links [[entre itens]] e de itens para arquivos." },
  { tipo: "tag", rotulo: "Tags", descricao: "Item → tag." },
  { tipo: "anexo", rotulo: "Anexos", descricao: "Item → arquivo anexado a ele." },
  { tipo: "evento_nota", rotulo: "Eventos e notas", descricao: "Notas ligadas a um evento." },
  { tipo: "evento_tarefa", rotulo: "Eventos e tarefas", descricao: "Tarefas ligadas a um evento." },
];

/** Configurações do Canvas. Ficam na conta (valem em todos os aparelhos), junto com as outras preferências. */
export function CanvasConfigScreen() {
  const [prefs, alterar, redefinir] = usePreferenciasCanvas();
  return (
    <div className="px-4 pt-[calc(env(safe-area-inset-top)+12px)] pb-nav-safe">
      <Cabecalho titulo="Canvas" />

      <Secao titulo="Organização">
        <Linha Icone={FolderTree} titulo="Agrupar por pastas" descricao="Sem agrupar, os cartões ficam livres. Agrupar usa só a primeira camada de pastas; subagrupar usa todas, uma moldura dentro da outra.">
          <Segmentado label="Agrupamento" valor={prefs.agrupamento} onChange={(agrupamento) => alterar({ agrupamento })} opcoes={[
            { id: "livre", rotulo: "Livre", Icone: Waypoints },
            { id: "grupo", rotulo: "Agrupar", Icone: LayoutGrid },
            { id: "subgrupo", rotulo: "Subagrupar", Icone: Layers },
          ]} />
        </Linha>
        <Linha Icone={Grid3x3} titulo="Tamanho dos cartões" descricao="Compacto mostra só o título; completo mostra também a pasta, detalhes e quantas ligações o item tem.">
          <Segmentado label="Tamanho dos cartões" valor={prefs.densidade} onChange={(densidade) => alterar({ densidade })} opcoes={[{ id: "compacto", rotulo: "Compacto" }, { id: "completo", rotulo: "Completo" }]} />
        </Linha>
        <Linha Icone={Magnet} titulo="Ímã na grade" descricao="Ao soltar, o cartão encaixa nos pontos do fundo.">
          <Toggle checked={prefs.imaGrade} onChange={(imaGrade) => alterar({ imaGrade })} label="Ímã na grade" />
        </Linha>
      </Secao>

      <Secao titulo="Linhas">
        <Linha Icone={Spline} titulo="Estilo das linhas" descricao="Curvas suaves, em circuito (só ângulos retos) ou retas.">
          <Segmentado label="Estilo das linhas" valor={prefs.estiloLinha} onChange={(estiloLinha) => alterar({ estiloLinha })} opcoes={[
            { id: "curva", rotulo: "Curva", Icone: Spline },
            { id: "circuito", rotulo: "Circuito", Icone: Workflow },
            { id: "reta", rotulo: "Reta", Icone: Waypoints },
          ]} />
        </Linha>
        <Linha Icone={ArrowUpRight} titulo="Setas" descricao="Mostra para onde a ligação aponta (quem menciona quem).">
          <Toggle checked={prefs.setas} onChange={(setas) => alterar({ setas })} label="Setas" />
        </Linha>
        <Linha Icone={Sparkles} titulo="Fluxo nas ligações" descricao="Pontinhos correm pelas linhas do item selecionado. Desligado com “Reduzir movimento”.">
          <Toggle checked={prefs.particulas} onChange={(particulas) => alterar({ particulas })} label="Fluxo nas ligações" />
        </Linha>
        {ARESTAS.map((a) => (
          <Linha key={a.tipo} Icone={Link2} titulo={a.rotulo} descricao={a.descricao}>
            <Toggle checked={prefs.arestas[a.tipo]} onChange={(v) => alterar({ arestas: { ...prefs.arestas, [a.tipo]: v } })} label={`Mostrar ligações: ${a.rotulo}`} />
          </Linha>
        ))}
      </Secao>

      <Secao titulo="O que aparece">
        {TIPOS.map((t) => (
          <Linha key={t.tipo} Icone={Layers} titulo={t.rotulo} descricao={t.descricao}>
            <Toggle checked={prefs.tipos[t.tipo]} onChange={(v) => alterar({ tipos: { ...prefs.tipos, [t.tipo]: v } })} label={`Mostrar ${t.rotulo.toLowerCase()}`} />
          </Linha>
        ))}
        <Linha Icone={Unlink} titulo="Itens sem conexão" descricao="Desligado, só aparece o que tem pelo menos uma ligação visível.">
          <Toggle checked={prefs.semConexao} onChange={(semConexao) => alterar({ semConexao })} label="Itens sem conexão" />
        </Linha>
      </Secao>

      <Secao titulo="Aparência">
        <Linha Icone={Sun} titulo="Brilho das conexões" descricao="O halo atrás de cada cartão acende conforme a quantidade de ligações. Zero apaga.">
          <Deslizante valor={prefs.brilho} min={L.brilho[0]} max={L.brilho[1]} passo={0.05} onChange={(brilho) => alterar({ brilho })} rotulo="Brilho das conexões" formatar={(v) => `${Math.round(v * 100)}%`} />
        </Linha>
        <Linha Icone={Grid3x3} titulo="Fundo pontilhado" descricao="Grade de pontos sob a mesa (preto no tema escuro, branco azulado no claro).">
          <Toggle checked={prefs.grade} onChange={(grade) => alterar({ grade })} label="Fundo pontilhado" />
        </Linha>
        {prefs.grade && (
          <Linha Icone={Grid3x3} titulo="Espaço entre os pontos" descricao="Também é o passo do ímã.">
            <Deslizante valor={prefs.gradeEspaco} min={L.gradeEspaco[0]} max={L.gradeEspaco[1]} passo={4} onChange={(gradeEspaco) => alterar({ gradeEspaco })} rotulo="Espaço entre os pontos" formatar={(v) => `${v}px`} />
          </Linha>
        )}
        <Linha Icone={Blend} titulo="Vidro nos cartões" descricao="Desfoca o que passa por trás dos cartões. Desligue se o aparelho ficar lento.">
          <Toggle checked={prefs.vidro} onChange={(vidro) => alterar({ vidro })} label="Vidro nos cartões" />
        </Linha>
      </Secao>

      <div className="mt-6 flex justify-end">
        <button type="button" onClick={redefinir} className="flex min-h-10 items-center gap-2 rounded-xl border border-border px-4 text-sm text-text-secondary hover:bg-surface-2"><RotateCcw size={15} />Restaurar padrões</button>
      </div>
    </div>
  );
}
