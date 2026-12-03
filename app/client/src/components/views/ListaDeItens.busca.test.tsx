import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const viewport = vi.hoisted(() => ({ desktop: true }));
vi.mock("@/lib/use-viewport", () => ({ useIsDesktop: () => viewport.desktop, useIsMobile: () => !viewport.desktop }));

vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, pastas: { ...original.pastas, listar: vi.fn() }, equipes: { ...original.equipes, listarMinhas: vi.fn() } };
});

import { equipes, pastas } from "@/lib/api";
import { RefreshProvider } from "@/lib/refresh-bus";
import { AppUIProvider } from "@/lib/ui-context";
import type { Tarefa } from "@/lib/types";
import { ListaDeItens } from "./ListaDeItens";
import { lerPreferenciasAplicativo, salvarPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { ESTADO_VAZIO } from "./filtros/modelo";

const tarefa = (id: string, titulo: string, extra: Partial<Tarefa> = {}): Tarefa => ({
  tipo: "tarefa", id, titulo, status: "pendente", scheduledAt: null, durationMin: 5, dueDate: null, espaco: "pessoal", dono: { id: "u1", nome: "Diogo" },
  encaixadaNaAgenda: false, prioridade: "baixa", atualizadoEm: "2026-09-20T10:00:00Z", criadoEm: "2026-09-01T10:00:00Z", pasta: null, tags: [], ...extra,
});
const ITENS = [tarefa("1", "Relatório mensal"), tarefa("2", "Comprar pão"), tarefa("3", "Revisar relatório do projeto"), tarefa("4", "Ligar para a Ana")];

function montar(props: { chaveFiltros?: string; pesquisavel?: boolean; abasEditaveis?: boolean } = {}) {
  return render(
    <MemoryRouter>
      <AppUIProvider>
        <RefreshProvider>
          <ListaDeItens chave="tarefas" tipoPastas="tarefa" modo="lista" itens={ITENS} placeholderBusca="Pesquisar em Trabalho…" {...props} />
        </RefreshProvider>
      </AppUIProvider>
    </MemoryRouter>,
  );
}
const titulosNaTela = () => ITENS.map((t) => t.titulo).filter((t) => screen.queryByText(t));
const abrirBusca = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Pesquisar" }));
  const campo = (await screen.findByRole("searchbox")) as HTMLInputElement;
  await waitFor(() => expect(document.activeElement).toBe(campo));
  return campo;
};

beforeEach(() => {
  viewport.desktop = true;
  localStorage.clear();
  vi.mocked(pastas.listar).mockResolvedValue({ subpastas: [] } as never);
  vi.mocked(equipes.listarMinhas).mockResolvedValue([]);
});

it("abre a mesma visualização como gráfico no desktop e calendário no mobile", () => {
  salvarPreferenciasAplicativo({
    ...lerPreferenciasAplicativo(),
    visualizacoes: [{ id: "agenda", nome: "Agenda", contexto: "tarefas", modo: "grafico", modoMobile: "calendario", filtros: ESTADO_VAZIO }],
  });
  const desktop = montar({ abasEditaveis: true });
  fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
  expect(screen.getByText("Pendente · 4")).toBeTruthy();
  desktop.unmount();
  viewport.desktop = false;
  montar({ abasEditaveis: true });
  expect(screen.getByRole("region", { name: "Calendário da visualização" })).toBeTruthy();
  expect(screen.getByText("Sem data (4)")).toBeTruthy();
});

it("mantém os filtros e o layout de uma visualização sem alterar o padrão", () => {
  salvarPreferenciasAplicativo({
    ...lerPreferenciasAplicativo(),
    visualizacoes: [{
      id: "relatorios", nome: "Relatórios", contexto: "tarefas", modo: "lista", modoMobile: "cards",
      filtros: ESTADO_VAZIO, campos: [], regras: [{ campo: "titulo", operador: "contem", valor: "relatorio" }],
    }],
  });
  const tela = montar({ abasEditaveis: true });
  fireEvent.click(screen.getByRole("button", { name: "Relatórios" }));
  expect(titulosNaTela()).toEqual(["Relatório mensal", "Revisar relatório do projeto"]);
  fireEvent.click(screen.getByRole("button", { name: "Relatórios" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Configurar visão" }));
  fireEvent.click(screen.getByRole("button", { name: /^Layout neste aparelho/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Gráfico" }));
  fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
  expect(screen.getByText("Pendente · 2")).toBeTruthy();
  expect(lerPreferenciasAplicativo().visualizacoes[0].modo).toBe("lista");
  tela.unmount();
  montar({ abasEditaveis: true });
  expect(screen.getByText("Pendente · 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Lista" }));
  expect(titulosNaTela()).toEqual(ITENS.map((item) => item.titulo));
});

it("oferece os layouts como abas removíveis e mantém as opções dentro de Filtros", () => {
  const tela = montar({ abasEditaveis: true });
  const tabela = () => screen.queryByRole("button", { name: "Tabela" });
  expect(tabela()).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Padrão" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Filtrar por pasta" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
  expect(screen.getByRole("button", { name: "Filtrar por pasta" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Fechar filtros" }));
  fireEvent.click(tabela()!);
  fireEvent.contextMenu(tabela()!);
  fireEvent.click(screen.getByRole("menuitem", { name: "Configurar visão" }));
  fireEvent.click(screen.getByRole("button", { name: "Excluir" }));
  fireEvent.click(screen.getByRole("button", { name: "Excluir visão" }));
  expect(tabela()).toBeNull();
  tela.unmount();
  montar({ abasEditaveis: true });
  expect(tabela()).toBeNull();
  expect(screen.getByRole("button", { name: "Grade" })).toBeTruthy();
});

describe("lupa de pesquisa na lista de tarefas", () => {
  it("só aparece onde a lista pede (nas tarefas); nas outras telas a barra fica como sempre foi", () => {
    montar({ pesquisavel: false });
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("fica ao lado de 'Ordenar' e filtra a lista enquanto se digita, dizendo quantos sobraram", async () => {
    montar({ pesquisavel: true });
    const ordenar = screen.getByRole("button", { name: /Ordenar/ });
    const lupa = screen.getByRole("search");
    expect(ordenar.compareDocumentPosition(lupa) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // logo depois de "Ordenar"

    const campo = await abrirBusca();
    expect(campo.placeholder).toBe("Pesquisar em Trabalho…");
    fireEvent.change(campo, { target: { value: "relatorio" } }); // sem acento acha "Relatório"
    await waitFor(() => expect(titulosNaTela()).toEqual(["Relatório mensal", "Revisar relatório do projeto"]));
    expect(screen.getByText("2 de 4")).toBeTruthy();
  });

  it("sem resultado avisa o que foi procurado; apagar o texto devolve tudo", async () => {
    montar({ pesquisavel: true });
    const campo = await abrirBusca();
    fireEvent.change(campo, { target: { value: "zzz" } });
    expect(await screen.findByText("Nada encontrado para “zzz”.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Limpar pesquisa" }));
    await waitFor(() => expect(titulosNaTela()).toHaveLength(4));
    expect(screen.queryByText(/Nada encontrado/)).toBeNull();
  });

  it("o 'Limpar' da barra de filtros também apaga a pesquisa", async () => {
    montar({ pesquisavel: true });
    fireEvent.change(await abrirBusca(), { target: { value: "pao" } });
    await waitFor(() => expect(titulosNaTela()).toEqual(["Comprar pão"]));
    const limpar = screen.getByRole("button", { name: /^Limpar$/ });
    limpar.focus(); // fireEvent não transfere o foco como um clique real.
    fireEvent.click(limpar);
    await waitFor(() => expect(titulosNaTela()).toHaveLength(4));
    expect(screen.getByRole("search").getAttribute("data-aberta")).toBe("false");
  });

  it("vale só para esta configuração: cada pasta guarda a sua pesquisa, e outra pasta não a herda", async () => {
    const a = montar({ pesquisavel: true, chaveFiltros: "tarefas:Trabalho" });
    fireEvent.change(await abrirBusca(), { target: { value: "pao" } });
    await waitFor(() => expect(titulosNaTela()).toEqual(["Comprar pão"]));
    a.unmount();

    // Outra pasta: sem pesquisa, lista inteira, barra recolhida.
    const b = montar({ pesquisavel: true, chaveFiltros: "tarefas:Casa" });
    await waitFor(() => expect(titulosNaTela()).toHaveLength(4));
    expect(screen.getByRole("search").getAttribute("data-aberta")).toBe("false");
    b.unmount();

    // De volta à primeira: a pesquisa dela continua lá, com a barra já aberta.
    montar({ pesquisavel: true, chaveFiltros: "tarefas:Trabalho" });
    await waitFor(() => expect(titulosNaTela()).toEqual(["Comprar pão"]));
    expect(screen.getByRole("search").getAttribute("data-aberta")).toBe("true");
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("pao");
  });
});


it("carrega a hierarquia completa e expande o seletor de pastas sem alterar o filtro", async () => {
  vi.mocked(pastas.listar).mockResolvedValue({ subpastas: [{ caminho: "Trabalho", nome: "Trabalho" }, { caminho: "Trabalho/Projeto", nome: "Projeto" }] } as never);
  montar();
  await waitFor(() => expect(pastas.listar).toHaveBeenCalledWith({ tipo: "tarefa", recursivo: true }));
  fireEvent.click(screen.getByRole("button", { name: "Filtrar por pasta" }));
  fireEvent.click(await screen.findByRole("button", { name: "Expandir Trabalho" }));
  expect(screen.getByRole("menuitemcheckbox", { name: "Projeto" })).toBeTruthy();
  expect(titulosNaTela()).toHaveLength(4);
});
