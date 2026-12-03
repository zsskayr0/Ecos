import { act, render, screen } from "@testing-library/react";
import { useMemo, useState } from "react";
import { describe, expect, it } from "vitest";
import { PausarRefresh, RefreshProvider, useRefreshBus } from "./refresh-bus";

let renders = 0;
function Leitor() {
  const { versao } = useRefreshBus();
  renders += 1;
  return <span data-testid="versao">{versao}</span>;
}

let avisar: () => void = () => {};
let mostrar: (v: boolean) => void = () => {};
function Cena() {
  const { notificar } = useRefreshBus();
  avisar = notificar;
  const [visivel, setVisivel] = useState(false);
  mostrar = setVisivel;
  // Como no TabContent: a árvore da aba é memoizada e só os consumidores do bus reagem.
  const conteudo = useMemo(() => <Leitor />, []);
  return <PausarRefresh pausado={!visivel}>{conteudo}</PausarRefresh>;
}

describe("PausarRefresh", () => {
  it("aba oculta não re-renderiza a cada aviso e alcança a versão atual ao aparecer", () => {
    renders = 0;
    render(<RefreshProvider><Cena /></RefreshProvider>);
    const inicial = renders;
    expect(screen.getByTestId("versao").textContent).toBe("0");

    act(() => { avisar(); avisar(); avisar(); });
    expect(screen.getByTestId("versao").textContent).toBe("0");
    expect(renders).toBe(inicial);

    act(() => mostrar(true));
    expect(screen.getByTestId("versao").textContent).toBe("3");

    act(() => avisar());
    expect(screen.getByTestId("versao").textContent).toBe("4");
  });
});
