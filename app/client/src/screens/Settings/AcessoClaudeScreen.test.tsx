import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { pendentes, aprovar, negar, ativas, revogar } = vi.hoisted(() => ({
  pendentes: vi.fn(), aprovar: vi.fn(), negar: vi.fn(), ativas: vi.fn(), revogar: vi.fn(),
}));

vi.mock("@/lib/api", async () => {
  const real = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...real, conexoesClaude: { pendentes, aprovar, negar, ativas, revogar } };
});

import { AcessoClaudeScreen } from "./AcessoClaudeScreen";

const daquiA = (s: number) => new Date(Date.now() + s * 1000).toISOString();
const pedido = { id: "P1", origem: "nuvem" as const, nome: "Claude Code", ip: "100.64.0.9", criado_em: daquiA(-10), expira_em: daquiA(110) };
const abrir = () => render(<MemoryRouter><AcessoClaudeScreen /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  pendentes.mockResolvedValue({ items: [pedido], validades_horas: [1, 8, 24] });
  ativas.mockResolvedValue({ items: [{ id: "C1", origem: "pc", nome: "Claude Desktop", criada_em: daquiA(-3600), expira_em: daquiA(3600), ultimo_uso_em: null }] });
  aprovar.mockResolvedValue({ ok: true, conexao_id: "C2", expira_em: daquiA(86400), cofre: null });
  revogar.mockResolvedValue({ ok: true });
  negar.mockResolvedValue({ ok: true });
});

describe("Configurações › Acesso do Claude", () => {
  it("só aprova depois de digitar o código inteiro, com a validade padrão de 24h", async () => {
    abrir();
    expect(await screen.findByText(/Claude Code numa sessão na nuvem/)).toBeTruthy();
    const aprovarBotao = screen.getByRole("button", { name: /Aprovar/ });
    expect((aprovarBotao as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Código do Claude"), { target: { value: "k7f-2qmx" } });
    expect((aprovarBotao as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(aprovarBotao);
    await waitFor(() => expect(aprovar).toHaveBeenCalledWith("P1", { codigo: "K7F-2QMX", validade_horas: 24, senha_cofre: undefined }));
  });

  it("destrancar o Cofre pede a senha antes de aprovar", async () => {
    abrir();
    fireEvent.change(await screen.findByLabelText("Código do Claude"), { target: { value: "K7F2QM9" } });
    fireEvent.click(screen.getByRole("switch", { name: "Destrancar o Cofre também" }));
    const aprovarBotao = screen.getByRole("button", { name: /Aprovar/ });
    expect((aprovarBotao as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Senha do Cofre"), { target: { value: "segredo" } });
    fireEvent.click(aprovarBotao);
    await waitFor(() => expect(aprovar).toHaveBeenCalledWith("P1", { codigo: "K7F2QM9", validade_horas: 24, senha_cofre: "segredo" }));
  });

  it("lista conexões ativas e revoga", async () => {
    abrir();
    expect(await screen.findByText(/Claude Desktop no computador/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Revogar/ }));
    await waitFor(() => expect(revogar).toHaveBeenCalledWith("C1"));
  });
});
