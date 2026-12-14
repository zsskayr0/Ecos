import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { inbox, notas, tarefas } from "@/lib/api";
import { lerMarkdown } from "@/lib/converter-arquivo";
import { InboxScreen } from "./InboxScreen";

vi.mock("@/lib/api", async (orig) => {
  const o = await orig<typeof import("@/lib/api")>();
  return { ...o, inbox: { listar: vi.fn(), enviar: vi.fn(), baixar: vi.fn(), excluir: vi.fn() }, notas: { ...o.notas, importar: vi.fn() }, tarefas: { ...o.tarefas, criar: vi.fn() } };
});
vi.mock("@/lib/ui-context", () => ({ useAppUI: () => ({ espacoAtivo: "pessoal" }) }));
vi.mock("@/lib/refresh-bus", () => ({ useRefreshBus: () => ({ versao: 0, notificar: vi.fn() }) }));

const TEXTO = "---\ntitulo: Plano\ntags: [casa, obra]\n---\n# Plano\n\n- item\n";
/** jsdom não implementa `File.text()`, que a conversão usa. */
const md = () => Object.assign(new File([TEXTO], "plano.md"), { text: async () => TEXTO });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(inbox.listar).mockResolvedValue({ itens: [{ nome: "plano.md", bytes: 10, chegou_em: "2026-12-14T10:00:00Z" }] });
  vi.mocked(inbox.baixar).mockResolvedValue(md());
  vi.mocked(inbox.excluir).mockResolvedValue({ ok: true });
  vi.mocked(notas.importar).mockResolvedValue({ id: "n1" } as never);
  vi.mocked(tarefas.criar).mockResolvedValue({ id: "t1" });
});

const abrir = () => render(<MemoryRouter><InboxScreen /></MemoryRouter>);

it("o cabeçalho do markdown vira título e etiquetas e sai do corpo", () => {
  expect(lerMarkdown("---\ntitle: \"A\"\ntags:\n  - x\n  - y\n---\n\ntexto\n", "a.md")).toEqual({ titulo: "A", tags: ["x", "y"], corpo: "texto\n" });
  expect(lerMarkdown("# Do texto\ncorpo", "a.md")).toEqual({ titulo: "Do texto", tags: [], corpo: "corpo" });
  expect(lerMarkdown("só corpo", "Nome.md").titulo).toBe("Nome");
});

it("vira tarefa e só então sai do Inbox", async () => {
  abrir();
  fireEvent.click(await screen.findByRole("button", { name: "Virar tarefa: plano.md" }));
  await waitFor(() => expect(inbox.excluir).toHaveBeenCalledWith("plano.md"));
  expect(tarefas.criar).toHaveBeenCalledWith({ titulo: "Plano", tags: ["casa", "obra"], corpo: "- item\n", espaco: "pessoal" });
});

it("se a conversão falha o arquivo continua no Inbox", async () => {
  vi.mocked(notas.importar).mockRejectedValue(new Error("x"));
  abrir();
  fireEvent.click(await screen.findByRole("button", { name: "Virar nota: plano.md" }));
  await waitFor(() => expect(notas.importar).toHaveBeenCalled());
  expect(inbox.excluir).not.toHaveBeenCalled();
});

it("soltar em “Virar nota” cria a nota sem passar pelo Inbox", async () => {
  abrir();
  const dataTransfer = { types: ["Files"], files: [md()], dropEffect: "" };
  fireEvent.dragEnter((await screen.findByRole("heading", { name: "Inbox" })), { dataTransfer });
  fireEvent.drop(screen.getByTestId("soltar-nota"), { dataTransfer });
  await waitFor(() => expect(notas.importar).toHaveBeenCalledWith(expect.objectContaining({ nome: "plano.md", espaco: "pessoal" })));
  expect(inbox.enviar).not.toHaveBeenCalled();
});
