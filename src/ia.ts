import type { Color, NormalMove, Role } from 'chessops/types';
import { destinos, type Estado, esPromocion, jugar } from './progresivo';

const VALOR_PIEZA: Record<Role, number> = {
  pawn: 100,
  knight: 320,
  bishop: 330,
  rook: 500,
  queen: 900,
  king: 20000,
};

export interface EstadisticasIA {
  nodosVisitados: number;
  podasRealizadas: number;
  tiempoMs: number;
  puntajeElegido: number;
}

let nodosVisitados = 0;
let podasRealizadas = 0;

/** 1. Función Heurística: evalúa qué tan bueno es el tablero para `colorIA` */
function evaluar(e: Estado, colorIA: Color): number {
  if (e.resultado) {
    if (!e.resultado.ganador) return 0; // Tablas
    return e.resultado.ganador === colorIA ? 100_000 : -100_000;
  }

  let puntaje = 0;
  for (const sq of e.pos.board.occupied) {
    const pieza = e.pos.board.get(sq)!;
    const valor = VALOR_PIEZA[pieza.role];
    puntaje += pieza.color === colorIA ? valor : -valor;
  }

  // Bonificación extra si el rival quedó en jaque al iniciar su serie
  if (e.hechas === 0 && e.pos.isCheck()) {
    puntaje += e.pos.turn === colorIA ? -150 : 150;
  }

  return puntaje;
}

/** 2. Generador y Ordenador de jugadas (clave para que Alfa-Beta pode rápido) */
function obtenerJugadasOrdenadas(e: Estado): NormalMove[] {
  const jugadas: NormalMove[] = [];
  const rolesPromo: Role[] = ['queen', 'knight', 'rook', 'bishop'];

  for (const [from, destSet] of destinos(e)) {
    for (const to of destSet) {
      const base: NormalMove = { from, to };
      if (esPromocion(e, base)) {
        for (const promotion of rolesPromo) jugadas.push({ ...base, promotion });
      } else {
        jugadas.push(base);
      }
    }
  }

  // Heurística de ordenamiento (Move Ordering): revisar primero capturas y promociones
  return jugadas.sort((a, b) => {
    const capA = e.pos.board.has(a.to) ? 10 : 0;
    const capB = e.pos.board.has(b.to) ? 10 : 0;
    const promoA = a.promotion ? 5 : 0;
    const promoB = b.promotion ? 5 : 0;
    return capB + promoB - (capA + promoA);
  });
}

/** 3. Minimax con Poda Alfa-Beta */
function alphabeta(
  e: Estado,
  seriesRestantes: number,
  alfa: number,
  beta: number,
  colorIA: Color,
  usarPoda: boolean,
): number {
  nodosVisitados++;
  if (e.resultado || seriesRestantes <= 0) {
    return evaluar(e, colorIA);
  }

  const esMax = e.pos.turn === colorIA;
  const jugadas = obtenerJugadasOrdenadas(e);

  if (esMax) {
    let mejorValor = -Infinity;
    for (const move of jugadas) {
      const sig = jugar(e, move);
      // Solo descontamos profundidad cuando cambia de serie (sig.hechas === 0)
      const nuevaProf = sig.hechas === 0 ? seriesRestantes - 1 : seriesRestantes;
      const val = alphabeta(sig, nuevaProf, alfa, beta, colorIA, usarPoda);

      mejorValor = Math.max(mejorValor, val);
      alfa = Math.max(alfa, mejorValor);

      if (usarPoda && beta <= alfa) {
        podasRealizadas++;
        break; // Poda Beta: el rival nunca permitiría llegar aquí
      }
    }
    return mejorValor;
  } else {
    let mejorValor = Infinity;
    for (const move of jugadas) {
      const sig = jugar(e, move);
      const nuevaProf = sig.hechas === 0 ? seriesRestantes - 1 : seriesRestantes;
      const val = alphabeta(sig, nuevaProf, alfa, beta, colorIA, usarPoda);

      mejorValor = Math.min(mejorValor, val);
      beta = Math.min(beta, mejorValor);
      if (usarPoda && beta <= alfa) {
        podasRealizadas++;
        break; // Poda Alfa: la IA ya tiene una opción mejor
      }
    }
    return mejorValor;
  }
}

/** Punto de entrada: devuelve el siguiente movimiento individual para la IA */
/**
 * Devuelve la mejor jugada junto con las estadísticas de exploración.
 * Puedes pasar `usarPoda = false` para comparar contra Minimax puro.
 */
export function elegirMejorJugada(
  e: Estado,
  seriesProfundidad = 1,
  usarPoda = true,
): { jugada?: NormalMove; stats: EstadisticasIA } {
  // --- 4. REINICIAR CONTADORES Y CRONÓMETRO ---
  nodosVisitados = 0;
  podasRealizadas = 0;
  const inicio = performance.now();

  const colorIA = e.pos.turn;
  const jugadas = obtenerJugadasOrdenadas(e);
  let mejorJugada: NormalMove | undefined;
  let mejorValor = -Infinity;
  let alfa = -Infinity;
  const beta = Infinity;

  for (const move of jugadas) {
    const sig = jugar(e, move);
    const nuevaProf = sig.hechas === 0 ? seriesProfundidad - 1 : seriesProfundidad;
    const val = alphabeta(sig, nuevaProf, alfa, beta, colorIA, usarPoda);

    if (val > mejorValor) {
      mejorValor = val;
      mejorJugada = move;
    }
    alfa = Math.max(alfa, mejorValor);
  }

  const tiempoMs = Number((performance.now() - inicio).toFixed(2));
  const stats: EstadisticasIA = {
    nodosVisitados,
    podasRealizadas,
    tiempoMs,
    puntajeElegido: mejorValor,
  };

  console.log(
    `[IA ${usarPoda ? 'Alfa-Beta' : 'Sin Poda'} | Serie ${e.serie} (${e.hechas + 1}/${e.serie})]`,
    stats,
  );

  return { jugada: mejorJugada, stats };
}
