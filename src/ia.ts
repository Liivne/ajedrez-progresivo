import type { Color, NormalMove, Role } from 'chessops/types';
import { aFen, destinos, type Estado, esPromocion, jugar } from './progresivo';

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
  /** Profundidad (en series) de la última iteración completada. */
  profundidadAlcanzada: number;
  /** Posiciones distintas guardadas en la tabla de transposición. */
  posicionesUnicas: number;
  /** La búsqueda se cortó por el límite de tiempo. */
  abortada: boolean;
}

export interface OpcionesIA {
  /** Tiempo máximo de búsqueda en milisegundos. */
  limiteMs?: number;
  /** Número máximo de jugadas que se expanden por nodo (búsqueda selectiva). */
  ancho?: number;
}

type FlagTT = 'exacta' | 'alfa' | 'beta';

interface EntradaTT {
  profundidad: number;
  valor: number;
  flag: FlagTT;
  mejor?: NormalMove;
}

interface Contexto {
  colorIA: Color;
  usarPoda: boolean;
  ancho: number;
  deadline: number;
  nodos: number;
  podas: number;
  abortada: boolean;
  tt: Map<string, EntradaTT>;
}

class BusquedaAbortada extends Error {}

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

/** Valor aproximado de una captura para ordenar jugadas (MVV-LVA). */
function valorCaptura(e: Estado, move: NormalMove): number {
  const pieza = e.pos.board.get(move.from);
  const victima = e.pos.board.get(move.to);

  if (victima && victima.color !== pieza?.color) {
    return VALOR_PIEZA[victima.role] - (pieza ? VALOR_PIEZA[pieza.role] / 10 : 0);
  }

  // Un peón que se mueve en diagonal a una casilla vacía solo puede ser al paso.
  if (pieza?.role === 'pawn' && (move.from & 7) !== (move.to & 7)) {
    return VALOR_PIEZA.pawn;
  }

  return 0;
}

interface JugadaCandidata {
  move: NormalMove;
  /** Estado resultante; se calcula una sola vez y se reutiliza al buscar. */
  sig: Estado;
  prioridad: number;
}

const PRIORIDAD_MATE = 1_000_000;
const PRIORIDAD_JAQUE = 200;

/** Prioriza mates, capturas/promociones valiosas y jaques. */
function prioridadJugada(e: Estado, move: NormalMove, sig: Estado): number {
  if (sig.resultado?.motivo === 'mate') return PRIORIDAD_MATE;

  const captura = valorCaptura(e, move);
  const promocion = move.promotion ? VALOR_PIEZA[move.promotion] : 0;
  // Tras `jugar`, `sig.pos.isCheck()` es true exactamente cuando la jugada da jaque.
  const jaque = sig.pos.isCheck() ? PRIORIDAD_JAQUE : 0;
  return captura + promocion + jaque;
}

function mismaJugada(a: NormalMove, b: NormalMove): boolean {
  return a.from === b.from && a.to === b.to && a.promotion === b.promotion;
}

/** 2. Generador y Ordenador de jugadas (clave para que Alfa-Beta pode rápido) */
function obtenerJugadasOrdenadas(e: Estado): JugadaCandidata[] {
  const movimientos: NormalMove[] = [];
  const rolesPromo: Role[] = ['queen', 'knight', 'rook', 'bishop'];

  for (const [from, destSet] of destinos(e)) {
    for (const to of destSet) {
      const base: NormalMove = { from, to };
      if (esPromocion(e, base)) {
        for (const promotion of rolesPromo) movimientos.push({ ...base, promotion });
      } else {
        movimientos.push(base);
      }
    }
  }

  const candidatas = movimientos.map(move => {
    const sig = jugar(e, move, false);
    return { move, sig, prioridad: prioridadJugada(e, move, sig) };
  });

  // El desempate fijo hace que dos búsquedas sobre la misma posición exploren
  // exactamente el mismo orden.
  return candidatas.sort((a, b) => {
    if (a.prioridad !== b.prioridad) return b.prioridad - a.prioridad;
    if (a.move.from !== b.move.from) return a.move.from - b.move.from;
    if (a.move.to !== b.move.to) return a.move.to - b.move.to;
    return (a.move.promotion ?? '').localeCompare(b.move.promotion ?? '');
  });
}

function ponerPrimero(jugadas: JugadaCandidata[], move: NormalMove): void {
  const i = jugadas.findIndex(j => mismaJugada(j.move, move));
  if (i > 0) jugadas.unshift(jugadas.splice(i, 1)[0]);
}

function limiteJugadas(e: Estado, total: number, ancho: number): number {
  // Si hay que esquivar un jaque al empezar la serie, no recortar: una evasión
  // descartada puede ser la única jugada legal.
  if (e.hechas === 0 && e.pos.isCheck()) return total;
  return Math.min(total, ancho);
}

/**
 * 3. Minimax con poda Alfa-Beta.
 *
 * La profundidad se mide en series: se descuenta solo cuando termina una serie
 * (`sig.hechas === 0`). Así la profundidad 2 ve la serie propia y la respuesta
 * completa del rival.
 */
function alphabeta(
  e: Estado,
  seriesRestantes: number,
  alfa: number,
  beta: number,
  ctx: Contexto,
): number {
  ctx.nodos++;
  if ((ctx.nodos & 127) === 0 && performance.now() >= ctx.deadline) {
    ctx.abortada = true;
    throw new BusquedaAbortada();
  }

  if (e.resultado || seriesRestantes <= 0) {
    return evaluar(e, ctx.colorIA);
  }

  const clave = `${aFen(e)}|${seriesRestantes}`;
  const entrada = ctx.tt.get(clave);
  if (entrada && entrada.profundidad >= seriesRestantes) {
    if (entrada.flag === 'exacta') return entrada.valor;
    if (entrada.flag === 'alfa' && entrada.valor <= alfa) return entrada.valor;
    if (entrada.flag === 'beta' && entrada.valor >= beta) return entrada.valor;
  }

  const esMax = e.pos.turn === ctx.colorIA;
  const jugadas = obtenerJugadasOrdenadas(e);
  if (entrada?.mejor) ponerPrimero(jugadas, entrada.mejor);

  const limite = limiteJugadas(e, jugadas.length, ctx.ancho);
  if (jugadas.length > limite) jugadas.length = limite;

  const alfaOriginal = alfa;
  const betaOriginal = beta;
  let mejorJugada: NormalMove | undefined;

  if (esMax) {
    let mejorValor = -Infinity;
    for (const { move, sig } of jugadas) {
      // Solo descontamos profundidad cuando cambia de serie (sig.hechas === 0)
      const nuevaProf = sig.hechas === 0 ? seriesRestantes - 1 : seriesRestantes;
      const val = alphabeta(sig, nuevaProf, alfa, beta, ctx);

      if (val > mejorValor) {
        mejorValor = val;
        mejorJugada = move;
      }
      alfa = Math.max(alfa, mejorValor);

      if (ctx.usarPoda && beta <= alfa) {
        ctx.podas++;
        break; // Poda Beta: el rival nunca permitiría llegar aquí
      }
    }
    guardarTT(ctx, clave, seriesRestantes, mejorValor, alfaOriginal, betaOriginal, mejorJugada);
    return mejorValor;
  }

  let mejorValor = Infinity;
  for (const { move, sig } of jugadas) {
    const nuevaProf = sig.hechas === 0 ? seriesRestantes - 1 : seriesRestantes;
    const val = alphabeta(sig, nuevaProf, alfa, beta, ctx);

    if (val < mejorValor) {
      mejorValor = val;
      mejorJugada = move;
    }
    beta = Math.min(beta, mejorValor);

    if (ctx.usarPoda && beta <= alfa) {
      ctx.podas++;
      break; // Poda Alfa: la IA ya tiene una opción mejor
    }
  }
  guardarTT(ctx, clave, seriesRestantes, mejorValor, alfaOriginal, betaOriginal, mejorJugada);
  return mejorValor;
}

function guardarTT(
  ctx: Contexto,
  clave: string,
  profundidad: number,
  valor: number,
  alfaOriginal: number,
  betaOriginal: number,
  mejor: NormalMove | undefined,
): void {
  // Sin poda se exploran todas las jugadas seleccionadas, así que el valor es exacto.
  const flag: FlagTT = !ctx.usarPoda
    ? 'exacta'
    : valor <= alfaOriginal
      ? 'alfa'
      : valor >= betaOriginal
        ? 'beta'
        : 'exacta';

  const previa = ctx.tt.get(clave);
  if (
    !previa ||
    previa.profundidad < profundidad ||
    (previa.profundidad === profundidad && (flag === 'exacta' || previa.flag !== 'exacta'))
  ) {
    ctx.tt.set(clave, { profundidad, valor, flag, mejor });
  }

  // La tabla es solo una caché; si crece demasiado, se vacía.
  if (ctx.tt.size > 300_000) ctx.tt.clear();
}

interface ResultadoRaiz {
  jugada?: NormalMove;
  valor: number;
  abortada: boolean;
}

function buscarRaiz(
  e: Estado,
  profundidad: number,
  ctx: Contexto,
  preferida?: NormalMove,
): ResultadoRaiz {
  const jugadas = obtenerJugadasOrdenadas(e);
  if (preferida) ponerPrimero(jugadas, preferida);

  // En la raíz conviene mirar un poco más ancho: es la decisión que más importa.
  const anchoRaiz = Math.max(ctx.ancho, 8);
  const limite = limiteJugadas(e, jugadas.length, anchoRaiz);
  if (jugadas.length > limite) jugadas.length = limite;

  let mejorJugada: NormalMove | undefined;
  let mejorValor = -Infinity;
  let alfa = -Infinity;
  const beta = Infinity;
  let abortada = false;

  for (const { move, sig } of jugadas) {
    if (performance.now() >= ctx.deadline) {
      ctx.abortada = true;
      abortada = true;
      break;
    }

    const nuevaProf = sig.hechas === 0 ? profundidad - 1 : profundidad;

    try {
      const val = alphabeta(sig, nuevaProf, alfa, beta, ctx);
      if (val > mejorValor) {
        mejorValor = val;
        mejorJugada = move;
      }
      alfa = Math.max(alfa, mejorValor);
    } catch (err) {
      if (err instanceof BusquedaAbortada) {
        abortada = true;
        break;
      }
      throw err;
    }
  }

  // Si el límite se agotó antes de evaluar la primera jugada, devolvemos la
  // primera legal para que la interfaz nunca se quede sin respuesta.
  if (!mejorJugada && jugadas.length > 0) {
    const primera = jugadas[0];
    mejorJugada = primera.move;
    mejorValor = evaluar(primera.sig, ctx.colorIA);
  }

  return { jugada: mejorJugada, valor: mejorValor, abortada };
}

/** Punto de entrada: devuelve el siguiente movimiento individual para la IA. */
/**
 * Devuelve la mejor jugada junto con las estadísticas de exploración.
 * La profundidad se mide en series (1 = solo mi serie, 2 = mi serie + la del rival).
 * `usarPoda = false` sirve para comparar contra Minimax puro.
 */
export function elegirMejorJugada(
  e: Estado,
  seriesProfundidad = 2,
  usarPoda = true,
  opciones: OpcionesIA = {},
): { jugada?: NormalMove; stats: EstadisticasIA } {
  const inicio = performance.now();
  const limiteMs = opciones.limiteMs ?? 8_000;
  const ancho = Math.max(2, Math.floor(opciones.ancho ?? 6));
  const profundidadMaxima = Math.max(1, Math.floor(seriesProfundidad));

  const ctx: Contexto = {
    colorIA: e.pos.turn,
    usarPoda,
    ancho,
    deadline: inicio + Math.max(0, limiteMs),
    nodos: 0,
    podas: 0,
    abortada: false,
    tt: new Map(),
  };

  if (e.resultado || !destinos(e).size) {
    const tiempoMs = Number((performance.now() - inicio).toFixed(2));
    return {
      jugada: undefined,
      stats: {
        nodosVisitados: 0,
        podasRealizadas: 0,
        tiempoMs,
        puntajeElegido: 0,
        profundidadAlcanzada: 0,
        posicionesUnicas: 0,
        abortada: false,
      },
    };
  }

  let mejorJugada: NormalMove | undefined;
  let mejorValor = -Infinity;
  let profundidadAlcanzada = 0;

  // Profundización iterativa: si la profundidad 2 no entra en el tiempo,
  // se conserva el resultado completo de la profundidad 1.
  for (let d = 1; d <= profundidadMaxima; d++) {
    const res = buscarRaiz(e, d, ctx, mejorJugada);
    if (res.abortada) {
      ctx.abortada = true;
      // Si ni siquiera la profundidad 1 terminó, usamos su mejor parcial.
      if (profundidadAlcanzada === 0 && res.jugada) {
        mejorJugada = res.jugada;
        mejorValor = res.valor;
      }
      break;
    }

    if (res.jugada) {
      mejorJugada = res.jugada;
      mejorValor = res.valor;
      profundidadAlcanzada = d;
    }
  }

  const tiempoMs = Number((performance.now() - inicio).toFixed(2));
  const stats: EstadisticasIA = {
    nodosVisitados: ctx.nodos,
    podasRealizadas: ctx.podas,
    tiempoMs,
    puntajeElegido: mejorValor,
    profundidadAlcanzada,
    posicionesUnicas: ctx.tt.size,
    abortada: ctx.abortada,
  };

  console.log(
    `[IA ${usarPoda ? 'Alfa-Beta' : 'Sin Poda'} | Serie ${e.serie} (${e.hechas + 1}/${e.serie}) | Prof. ${profundidadAlcanzada}]`,
    stats,
  );

  return { jugada: mejorJugada, stats };
}
