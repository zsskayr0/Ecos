import { avisar } from "./toast";
import { mensagemDeErro } from "./erros";

/**
 * Princípio otimista: a tela segue em frente (navega, esvazia o campo, atualiza a lista) e o pedido ao servidor roda por
 * trás. Se o servidor recusar, a pessoa recebe um aviso com "Tentar de novo" — o que ela fez nunca some em silêncio.
 * `aoConcluir` roda quando o servidor confirma (ex.: avisar o resto do app para recarregar).
 */
export function enviarEmSegundoPlano<T>(
  tarefa: () => Promise<T>,
  { falha, aoConcluir, aoFalhar }: { falha: string; aoConcluir?: (resultado: T) => void; aoFalhar?: () => void },
): void {
  const executar = (): void => {
    tarefa().then(
      (resultado) => aoConcluir?.(resultado),
      (erro) => {
        aoFalhar?.();
        avisar(mensagemDeErro(erro, falha), "erro", { rotulo: "Tentar de novo", aoClicar: executar });
      },
    );
  };
  executar();
}
