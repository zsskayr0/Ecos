import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ESTADO_VAZIO } from "./filtros/modelo";
import { VisualizacoesPersonalizadas } from "./VisualizacoesPersonalizadas";

const escolher = (campo: string, opcao: string) => {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${campo}`) }));
  fireEvent.click(within(screen.getByRole("menu", { name: campo })).getByRole("menuitemradio", { name: opcao }));
};

it("cria um quadro com apresentação própria no celular e sem filtros embutidos", () => {
  const salvar = vi.fn();
  const selecionar = vi.fn();
  const filtros = { ...ESTADO_VAZIO, prioridade: "alta" as const };
  render(<VisualizacoesPersonalizadas contexto="tarefas" visualizacoes={[]} ativa={null} modo="tabela" filtros={filtros} selecionar={selecionar} salvar={salvar} excluir={vi.fn()} mudarModoLocal={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: /Nova visão/i }));
  fireEvent.change(screen.getByLabelText("Nome"), { target: { value: "Urgentes" } });
  escolher("No computador", "Board");
  escolher("No celular", "Lista");
  fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  expect(salvar).toHaveBeenCalledWith(expect.objectContaining({ nome: "Urgentes", modo: "board", modoMobile: "lista", filtros: ESTADO_VAZIO }));
  expect(selecionar).toHaveBeenCalledWith(salvar.mock.calls[0][0].id);
});
