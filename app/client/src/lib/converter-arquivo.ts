import { notas, tarefas } from "@/lib/api";
import { docxParaMarkdown, importarArquivoComoNota } from "@/lib/importar-nota";

export type TipoConversao = "nota" | "tarefa";

const TEXTO = /\.(md|markdown|txt)$/i;
const DOCX = /\.docx$/i;
const LIMITE_TEXTO = 2 * 1024 * 1024;

const semExtensao = (nome: string) => nome.replace(/\.[^.]+$/, "") || nome;
const semAspas = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, "$2");

/** Título, etiquetas e corpo de um markdown: o cabeçalho `---` (se houver) sai do corpo; sem `titulo` nele, vale o
 * primeiro `# Título` do texto e, por fim, o nome do arquivo. */
export function lerMarkdown(texto: string, nomeArquivo: string): { titulo: string; tags: string[]; corpo: string } {
  let corpo = texto.replace(/^\uFEFF/, "");
  let titulo = "";
  let tags: string[] = [];
  const cabecalho = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(corpo);
  if (cabecalho) {
    corpo = corpo.slice(cabecalho[0].length);
    const linhas = cabecalho[1].split(/\r?\n/);
    linhas.forEach((linha, i) => {
      const m = /^(titulo|title|tags):[ \t]*(.*)$/.exec(linha);
      if (!m) return;
      if (m[1] !== "tags") titulo = semAspas(m[2]);
      else if (m[2].trim()) tags = m[2].replace(/^\s*\[|\]\s*$/g, "").split(",").map(semAspas).filter(Boolean);
      else for (const seguinte of linhas.slice(i + 1)) {
        const item = /^\s*-\s+(.*)$/.exec(seguinte);
        if (!item) break;
        tags.push(semAspas(item[1]));
      }
    });
  }
  corpo = corpo.replace(/^(?:[ \t]*\r?\n)+/, "");
  const h1 = /^#[ \t]+(.+?)[ \t]*(?:\r?\n|$)/.exec(corpo);
  // O `# Título` que repete o título sai do corpo: a tarefa já o mostra em cima.
  if (h1 && (!titulo || h1[1] === titulo)) {
    titulo = h1[1];
    corpo = corpo.slice(h1[0].length).replace(/^(?:[ \t]*\r?\n)+/, "");
  }
  return { titulo: titulo || semExtensao(nomeArquivo), tags, corpo };
}

async function docxComoTarefa(arquivo: File, espaco: string, pasta?: string): Promise<string> {
  const { markdown, imagens } = await docxParaMarkdown(await arquivo.arrayBuffer());
  const { titulo, tags, corpo } = lerMarkdown(markdown, arquivo.name);
  const { id } = await tarefas.criar({ titulo, tags, corpo, espaco, pasta });
  if (!imagens.length) return id;
  let final = corpo;
  for (const im of imagens) {
    try {
      const ext = im.nome.split(".").pop()?.toLowerCase() ?? "png";
      const r = await tarefas.anexos.enviar(id, new File([im.dados as Uint8Array<ArrayBuffer>], im.nome, { type: `image/${ext === "jpg" ? "jpeg" : ext}` }));
      final = final.split(`(${im.marcador})`).join(`(${r.url_relativa})`);
    } catch {
      final = final.split(`(${im.marcador})`).join("(imagem-nao-importada)");
    }
  }
  await tarefas.atualizar(id, { corpo: final });
  return id;
}

/** Transforma um arquivo em nota ou tarefa nova e devolve o id. Texto (.md, .txt, .docx) vira o conteúdo; qualquer
 * outro arquivo vira o anexo de um item com o nome dele. */
export async function converterArquivo(arquivo: File, tipo: TipoConversao, espaco: string, pasta?: string): Promise<string> {
  if (DOCX.test(arquivo.name)) return tipo === "nota" ? importarArquivoComoNota(arquivo, pasta, espaco) : docxComoTarefa(arquivo, espaco, pasta);
  if (TEXTO.test(arquivo.name)) {
    if (arquivo.size > LIMITE_TEXTO) throw new Error("maior que 2 MB");
    const texto = await arquivo.text();
    if (tipo === "tarefa") {
      const { titulo, tags, corpo } = lerMarkdown(texto, arquivo.name);
      return (await tarefas.criar({ titulo, tags, corpo, espaco, pasta })).id;
    }
    return (await notas.importar({ nome: `${semExtensao(arquivo.name)}.md`, conteudo: texto, espaco, pasta })).id;
  }
  const alvo = tipo === "nota" ? notas : tarefas;
  const { id } = await alvo.criar({ titulo: semExtensao(arquivo.name), espaco, pasta });
  try {
    await alvo.anexos.enviar(id, arquivo);
  } catch (e) {
    // Sem o anexo o item fica vazio: desfaz para o arquivo poder ser tentado de novo.
    await alvo.excluir(id).catch(() => undefined);
    throw e;
  }
  return id;
}

export const rotaDoItem = (tipo: TipoConversao, id: string) => (tipo === "nota" ? `/notas/nota/${id}` : `/tarefa/${id}`);
