import { lerPreferenciasAplicativo } from "@/lib/preferencias-aplicativo";
import { useIsMobile } from "@/lib/use-viewport";

/** Nota/tarefa nova abre com o título já focado? Preferência separada para computador e celular. */
export function useTituloNovoComFoco(): boolean {
  const celular = useIsMobile();
  const prefs = lerPreferenciasAplicativo();
  return celular ? prefs.tituloNovoComFocoCelular : prefs.tituloNovoComFocoDesktop;
}
