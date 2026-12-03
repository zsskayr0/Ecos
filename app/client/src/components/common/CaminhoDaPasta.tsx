import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { caminhoPastaNaRota } from "@/lib/pasta-contexto";

export function CaminhoDaPasta({ modulo, caminho }: { modulo: "notas" | "tarefas"; caminho: string }) {
  const partes = caminho.split("/").filter(Boolean);
  if (partes.length === 0) return null;
  const raiz = `/${modulo}`;
  const classeLink = "rounded-sm text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-steel-400";
  return (
    <nav aria-label="Caminho da pasta" className="mb-2 text-xs">
      <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <li><Link to={raiz} className={classeLink}>{modulo === "notas" ? "Notas" : "Tarefas"}</Link></li>
        {partes.map((nome, indice) => {
          const caminhoParcial = partes.slice(0, indice + 1).join("/");
          return (
            <li key={caminhoParcial} className="flex min-w-0 items-center gap-1.5">
              <ChevronRight size={12} aria-hidden className="shrink-0 text-text-muted opacity-60" />
              {indice === partes.length - 1
                ? <span aria-current="page" className="break-words font-medium text-text-secondary">{nome}</span>
                : <Link to={`${raiz}/pasta/${caminhoPastaNaRota(caminhoParcial)}`} className={`break-words ${classeLink}`}>{nome}</Link>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
