import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { arquivos, inbox, notas, tarefas } from "@/lib/api";
import { useReceberArquivos } from "@/lib/receber-arquivos";
import { ArrastoDeArquivos } from "@/desktop/ArrastoDeArquivos";
import { PerguntaTipoHost } from "./PerguntaTipoHost";
import { SoltarArquivos } from "./SoltarArquivos";

vi.mock("@/lib/api", async (orig) => {
  const o = await orig<typeof import("@/lib/api")>();
  return { ...o, inbox: { ...o.inbox, enviar: vi.fn() }, arquivos: { ...o.arquivos, enviar: vi.fn() }, notas: { ...o.notas, importar: vi.fn() }, tarefas: { ...o.tarefas, criar: vi.fn() } };
});
vi.mock("@/lib/ui-context", () => ({ useAppUI: () => ({ espacoAtivo: "pessoal" }) }));
vi.mock("@/lib/refresh-bus", () => ({ useRefreshBus: () => ({ notificar: vi.fn() }) }));

/** jsdom não implementa `File.text()`, que a conversão usa. */
const texto = (conteudo: string, nome: string) => {
  const arquivo = Object.assign(new File([conteudo], nome), { text: async () => conteudo });
  arquivo.slice = () => ({ text: async () => conteudo }) as Blob;
  return arquivo;
};
const dt = (...files: File[]) => ({ dataTransfer: { types: ["Files"], files, dropEffect: "none" } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(notas.importar).mockResolvedValue({ id: "n1" } as never);
  vi.mocked(tarefas.criar).mockResolvedValue({ id: "t1" });
  vi.mocked(arquivos.enviar).mockResolvedValue({ caminho: "a", nome: "a" });
  vi.mocked(inbox.enviar).mockResolvedValue({ nome: "a" });
});

it("na tela de Tarefas o .md vira tarefa na pasta aberta", async () => {
  render(<SoltarArquivos tipo="tarefa" pasta="Obra"><p>tela</p></SoltarArquivos>);
  fireEvent.drop(screen.getByText("tela"), dt(texto("# Pintar\ncorpo", "a.md")));
  await waitFor(() => expect(tarefas.criar).toHaveBeenCalledWith({ titulo: "Pintar", tags: [], corpo: "corpo", espaco: "pessoal", pasta: "Obra" }));
  expect(notas.importar).not.toHaveBeenCalled();
});

function Explorador() {
  const receber = useReceberArquivos();
  return <><button onClick={() => void receber([texto("oi", "a.md"), texto("%PDF", "b.pdf"), texto("---\nid: x\n---\n", "c.md")], { pasta: "Obra", espaco: "pessoal" })}>soltar</button><PerguntaTipoHost /></>;
}

it("no explorador pergunta se o texto é nota ou tarefa; o resto e o que já é do Ecos entram como arquivo", async () => {
  render(<Explorador />);
  fireEvent.click(screen.getByText("soltar"));
  fireEvent.click(await screen.findByRole("button", { name: "Nota" }));
  await waitFor(() => expect(arquivos.enviar).toHaveBeenCalledTimes(2));
  expect(notas.importar).toHaveBeenCalledTimes(1);
  expect(notas.importar).toHaveBeenCalledWith({ nome: "a.md", conteudo: "oi", espaco: "pessoal", pasta: "Obra" });
});

it("cancelar a pergunta não grava nada", async () => {
  render(<Explorador />);
  fireEvent.click(screen.getByText("soltar"));
  fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(arquivos.enviar).not.toHaveBeenCalled();
  expect(notas.importar).not.toHaveBeenCalled();
});

it("arrastar para a janela mostra o alvo do Inbox; fora dele o arquivo é recusado", async () => {
  render(<><ArrastoDeArquivos /><p>qualquer tela</p></>);
  const arquivo = texto("x", "a.pdf");
  expect(fireEvent.dragOver(screen.getByText("qualquer tela"), dt(arquivo))).toBe(false);
  fireEvent.drop(screen.getByTestId("alvo-inbox"), dt(arquivo));
  await waitFor(() => expect(inbox.enviar).toHaveBeenCalledWith(arquivo));
});
