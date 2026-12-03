/// Calcula as rotas em circuito fora do thread da interface (ver `roteamento.ts`).
import { rotear, type PedidoRota } from "./roteamento";
import type { Retangulo } from "./tipos";

interface Mensagem { seq: number; cartoes: Retangulo[]; pedidos: PedidoRota[] }

const ctx = self as unknown as { onmessage: ((e: MessageEvent<Mensagem>) => void) | null; postMessage: (m: unknown) => void };

ctx.onmessage = (e) => {
  const { seq, cartoes, pedidos } = e.data;
  ctx.postMessage({ seq, ...rotear(cartoes, pedidos) });
};
