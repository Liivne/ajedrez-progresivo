import { attacks, kingAttacks } from 'chessops/attacks';
import type { Color, NormalMove, Role } from 'chessops/types';
import {
  combinarPesos,
  filaRelativa,
  PESOS_POR_DEFECTO,
  unidadesEscudoRey,
  type PesosEvaluacion,
  type PesosEvaluacionParcial,
} from './pesos';
import { aFen, destinos, type Estado, esPromocion, jugar } from './progresivo';

export {
  caracteristicasEvaluacion,
  combinarPesos,
  DIMENSIONES_EVALUACION,
  NUM_DIMENSIONES_EVALUACION,
  PESOS_POR_DEFECTO,
  pesosAJSON,
  pesosAVector,
  pesosDesdeJSON,
  ROLES_MATERIAL,
  vectorAPesos,
  type PesosEvaluacion,
  type PesosEvaluacionParcial,
} from './pesos';

/**
 * Evalúa con unos pesos ya normalizados. Uso interno de la búsqueda para no
 * volver a combinar los pesos en cada nodo.
 */
export function evaluarConPesos(e: Estado, colorIA: Color, pesos: PesosEvaluacion): number {
  if (e.resultado) {
    if (!e.resultado.ganador) return 0; // Tablas
    return e.resultado.ganador === colorIA ? 100_000 : -100_000;
  }

  let blancas = 0;
  let negras = 0;
  const alfiles = { white: 0, black: 0 };

  for (const sq of e.pos.board.occupied) {
    const pieza = e.pos.board.get(sq)!;
    if (pieza.role === 'king') continue;

    const signo = pieza.color === 'white' ? 1 : -1;
    let valor = pesos.valorPieza[pieza.role];

    if (pieza.role === 'pawn') {
      valor += pesos.bonoAvancePeon[filaRelativa(pieza.color, sq)] ?? 0;
      const archivo = sq & 7;
      if ((archivo === 3 || archivo === 4) && filaRelativa(pieza.color, sq) >= 2) {
        valor += pesos.bonoPeonCentral;
      }
    } else if (pieza.role === 'bishop') {
      alfiles[pieza.color]++;
      if (filaRelativa(pieza.color, sq) === 0) valor -= pesos.penalizacionDesarrollo;
    } else if (pieza.role === 'knight') {
      if (filaRelativa(pieza.color, sq) === 0) valor -= pesos.penalizacionDesarrollo;
    }

    if (signo > 0) blancas += valor;
    else negras += valor;
  }

  for (const color of ['white', 'black'] as const) {
    const rey = e.pos.board.kingOf(color);
    const seguridad =
      rey === undefined
        ? 0
        : pesos.bonoEscudoRey * unidadesEscudoRey(e, color) -
          pesos.penalizacionReyExpuesto * filaRelativa(color, rey);
    if (color === 'white') blancas += seguridad;
    else negras += seguridad;

    if (alfiles[color] >= 2) {
      if (color === 'white') blancas += pesos.bonoParejaAlfiles;
      else negras += pesos.bonoParejaAlfiles;
    }
  }

  let puntaje = colorIA === 'white' ? blancas - negras : negras - blancas;

  // Bonificación si el rival quedó en jaque al iniciar su serie.
  if (e.hechas === 0 && e.pos.isCheck()) {
    puntaje += e.pos.turn === colorIA ? -pesos.bonoJaque : pesos.bonoJaque;
  }

  return puntaje;
}

/**
 * 1. Función Heurística: evalúa qué tan bueno es el tablero para `colorIA`.
 *
 * Además del material incluye términos adaptados al progresivo escocés:
 * peligro de promoción (peones avanzados), seguridad del rey, desarrollo,
 * control del centro con peones, pareja de alfiles y un bono moderado por jaque.
 * Los pesos son configurables mediante `pesos`; sin ellos se usan los valores
 * por defecto (el comportamiento histórico de la IA).
 */
export function evaluar(
  e: Estado,
  colorIA: Color = e.pos.turn,
  pesos?: PesosEvaluacionParcial,
): number {
  return evaluarConPesos(e, colorIA, pesos ? combinarPesos(pesos) : PESOS_POR_DEFECTO);
}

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
  /** Jugadas de raíz descartadas porque permitían mate al rival en su serie. */
  amenazasDeMateEvitadas: number;
  /** Se encontró y devolvió un mate mediante la búsqueda A*. */
  mateAStar: boolean;
  /** Longitud de la secuencia de mate encontrada por A* (0 si no hay). */
  jugadasHastaMate: number;
  /** Nodos expandidos por el buscador A* de mates. */
  nodosAStar: number;
}

export interface OpcionesIA {
  /** Tiempo máximo de búsqueda en milisegundos. */
  limiteMs?: number;
  /** Número máximo de jugadas que se expanden por nodo (búsqueda selectiva). */
  ancho?: number;
  /** Descarta jugadas que dejan al rival un mate forzado en su próxima serie. */
  prevenirMate?: boolean;
  /** Antes de minimax, busca un mate propio con A* (fase 1). */
  buscarMates?: boolean;
  /** Pesos de evaluación personalizados (parciales); se combinan con los defaults. */
  pesos?: PesosEvaluacionParcial;
  /** Omite los console.log de depuración (útil al generar datasets). */
  silenciarLogs?: boolean;
  /**
   * Límite opcional de nodos de búsqueda. Si se indica, la búsqueda se corta
   * de forma determinista al alcanzarlo (útil para enfrentar modelos con las
   * mismas condiciones sin depender del reloj).
   */
  limiteNodos?: number;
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
  pesos: PesosEvaluacion;
  usarPoda: boolean;
  ancho: number;
  deadline: number;
  /** Límite absoluto, incluyendo el presupuesto reservado para evitar mates. */
  deadlineTotal: number;
  /** Tiempo reservado para comprobar amenazas de mate del rival. */
  presupuestoMateMs: number;
  /** Tope de tiempo para comprobar una sola jugada candidata. */
  matePorJugadaMs: number;
  prevenirMate: boolean;
  amenazasEvitadas: number;
  cacheMate: Map<string, boolean>;
  nodos: number;
  nodosMax: number | undefined;
  podas: number;
  abortada: boolean;
  tt: Map<string, EntradaTT>;
}

class BusquedaAbortada extends Error {}

/** Valor aproximado de una captura para ordenar jugadas (MVV-LVA). */
function valorCaptura(e: Estado, move: NormalMove, pesos: PesosEvaluacion): number {
  const pieza = e.pos.board.get(move.from);
  const victima = e.pos.board.get(move.to);

  if (victima && victima.color !== pieza?.color) {
    return pesos.valorPieza[victima.role] - (pieza ? pesos.valorPieza[pieza.role] / 10 : 0);
  }

  // Un peón que se mueve en diagonal a una casilla vacía solo puede ser al paso.
  if (pieza?.role === 'pawn' && (move.from & 7) !== (move.to & 7)) {
    return pesos.valorPieza.pawn;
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
function prioridadJugada(
  e: Estado,
  move: NormalMove,
  sig: Estado,
  pesos: PesosEvaluacion,
): number {
  if (sig.resultado?.motivo === 'mate') return PRIORIDAD_MATE;

  const captura = valorCaptura(e, move, pesos);
  const promocion = move.promotion ? pesos.valorPieza[move.promotion] : 0;
  // Tras `jugar`, `sig.pos.isCheck()` es true exactamente cuando la jugada da jaque.
  const jaque = sig.pos.isCheck() ? PRIORIDAD_JAQUE : 0;
  return captura + promocion + jaque;
}

function mismaJugada(a: NormalMove, b: NormalMove): boolean {
  return a.from === b.from && a.to === b.to && a.promotion === b.promotion;
}

export function generarMovimientosLegales(e: Estado): NormalMove[] {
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
  return movimientos;
}

/** 2. Generador y Ordenador de jugadas (clave para que Alfa-Beta pode rápido) */
function obtenerJugadasOrdenadas(e: Estado, pesos: PesosEvaluacion): JugadaCandidata[] {
  const movimientos = generarMovimientosLegales(e);
  const candidatas = movimientos.map(move => {
    const sig = jugar(e, move, false);
    return { move, sig, prioridad: prioridadJugada(e, move, sig, pesos) };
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

export interface OpcionesMateAStar {
  limiteMs?: number;
  /**
   * Peso del término de distancia de A* (relativo al largo restante de la
   * serie). 0 degrada a búsqueda best-first guiada solo por la heurística.
   */
  pesoDistancia?: number;
}

export interface ResultadoMateAStar {
  encontrado: boolean;
  camino: NormalMove[];
  nodos: number;
  abortada: boolean;
}

interface NodoAStar {
  estado: Estado;
  camino: NormalMove[];
  prioridad: number;
}

class MonticuloMax {
  private elementos: NodoAStar[] = [];

  get tamaño(): number {
    return this.elementos.length;
  }

  insertar(nodo: NodoAStar): void {
    const a = this.elementos;
    a.push(nodo);
    let i = a.length - 1;
    while (i > 0) {
      const padre = (i - 1) >> 1;
      if (a[padre].prioridad >= a[i].prioridad) break;
      [a[padre], a[i]] = [a[i], a[padre]];
      i = padre;
    }
  }

  extraer(): NodoAStar | undefined {
    const a = this.elementos;
    if (a.length === 0) return undefined;
    const raiz = a[0];
    const ultimo = a.pop()!;
    if (a.length > 0) {
      a[0] = ultimo;
      let i = 0;
      for (;;) {
        const izquierdo = i * 2 + 1;
        const derecho = izquierdo + 1;
        let mayor = i;
        if (izquierdo < a.length && a[izquierdo].prioridad > a[mayor].prioridad) mayor = izquierdo;
        if (derecho < a.length && a[derecho].prioridad > a[mayor].prioridad) mayor = derecho;
        if (mayor === i) break;
        [a[i], a[mayor]] = [a[mayor], a[i]];
        i = mayor;
      }
    }
    return raiz;
  }
}

/**
 * Heurística "Covering" del artículo de Janko y Guid, adaptada al progreso
 * escocés: cuenta cuántas veces cubren las piezas atacantes las casillas de
 * mate alrededor del rey rival (incluido el propio rey), sumando las
 * coberturas múltiples. Añade un pequeño bono por peones cerca de coronar.
 */
function heuristicaMateAStar(e: Estado, colorAtacante: Color): number {
  const reyRival = e.pos.board.kingOf(colorAtacante === 'white' ? 'black' : 'white');
  if (reyRival === undefined) return 0;

  const casillasDeMate = kingAttacks(reyRival).with(reyRival);
  const ocupadas = e.pos.board.occupied;
  let valor = 0;

  for (const sq of e.pos.board[colorAtacante]) {
    const pieza = e.pos.board.get(sq);
    if (!pieza) continue;
    valor += attacks(pieza, sq, ocupadas).intersect(casillasDeMate).size();

    if (pieza.role === 'pawn') {
      const fila = filaRelativa(colorAtacante, sq);
      if (fila === 6) valor += 4;
      else if (fila === 5) valor += 2;
      else if (fila === 4) valor += 1;
    }
  }

  return valor;
}

/**
 * Búsqueda de mate dentro de la serie actual con A* y la heurística Covering.
 *
 * Es una búsqueda de un solo jugador: se expanden las jugadas del atacante
 * hasta encontrar un jaque mate. Un jaque sin mate o completar la serie sin
 * mate cierra esa rama, porque el turno pasa al rival. La distancia se pondera
 * con el largo restante de la serie, como en el A* ponderado del artículo.
 */
export function buscarMateAStar(e: Estado, opciones: OpcionesMateAStar = {}): ResultadoMateAStar {
  const colorAtacante = e.pos.turn;
  if (e.resultado) {
    const encontrado = e.resultado.motivo === 'mate' && e.resultado.ganador === colorAtacante;
    return { encontrado, camino: [], nodos: 0, abortada: false };
  }

  const limiteMs = Math.max(0, opciones.limiteMs ?? 1_000);
  const deadline = performance.now() + limiteMs;
  const maxProfundidad = Math.max(1, e.serie - e.hechas);
  const pesoDistancia = (opciones.pesoDistancia ?? 0.25) / maxProfundidad;

  const visitadas = new Set<string>();
  const monticulo = new MonticuloMax();
  visitadas.add(aFen(e));
  monticulo.insertar({
    estado: e,
    camino: [],
    prioridad: heuristicaMateAStar(e, colorAtacante),
  });

  let nodos = 0;

  while (monticulo.tamaño > 0) {
    if (performance.now() >= deadline) {
      return { encontrado: false, camino: [], nodos, abortada: true };
    }

    const nodo = monticulo.extraer()!;
    nodos++;

    for (const move of generarMovimientosLegales(nodo.estado)) {
      const sig = jugar(nodo.estado, move, false);
      const camino = [...nodo.camino, move];

      if (sig.resultado?.motivo === 'mate') {
        if (sig.resultado.ganador === colorAtacante) {
          return { encontrado: true, camino, nodos, abortada: false };
        }
        continue;
      }
      if (sig.resultado) continue; // tablas
      // Un jaque o el final de la serie terminan el turno sin mate.
      if (sig.hechas === 0) continue;

      const clave = aFen(sig);
      if (visitadas.has(clave)) continue;
      visitadas.add(clave);

      const prioridad = heuristicaMateAStar(sig, colorAtacante) - pesoDistancia * camino.length;
      monticulo.insertar({ estado: sig, camino, prioridad });
    }
  }

  return { encontrado: false, camino: [], nodos, abortada: false };
}

/**
 * ¿El jugador que tiene el turno puede dar mate dentro de su serie actual?
 * Usa la búsqueda A* con heurística Covering.
 */
export function hayMateEnSerie(e: Estado, limiteMs = 1_000): boolean {
  if (e.resultado) return e.resultado.motivo === 'mate' && e.resultado.ganador === e.pos.turn;
  return buscarMateAStar(e, { limiteMs }).encontrado;
}

/**
 * Comprueba, con caché y un tope de tiempo, si el rival puede dar mate en su
 * próxima serie. Solo tiene sentido cuando la jugada evaluada termina nuestra
 * serie (`sig.hechas === 0`): hasta entonces el rival no mueve.
 */
function hayAmenazaMate(sig: Estado, ctx: Contexto): boolean {
  if (!ctx.prevenirMate || sig.resultado || sig.hechas !== 0) return false;

  const clave = aFen(sig);
  const previa = ctx.cacheMate.get(clave);
  if (previa !== undefined) return previa;

  const restante = Math.min(ctx.matePorJugadaMs, ctx.deadlineTotal - performance.now());
  if (restante <= 0) {
    ctx.cacheMate.set(clave, false);
    return false;
  }

  const amenaza = hayMateEnSerie(sig, restante);
  ctx.cacheMate.set(clave, amenaza);
  if (amenaza) ctx.amenazasEvitadas++;
  return amenaza;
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
  if (
    (ctx.nodos & 127) === 0 &&
    (performance.now() >= ctx.deadline || (ctx.nodosMax !== undefined && ctx.nodos >= ctx.nodosMax))
  ) {
    ctx.abortada = true;
    throw new BusquedaAbortada();
  }

  if (e.resultado || seriesRestantes <= 0) {
    return evaluarConPesos(e, ctx.colorIA, ctx.pesos);
  }

  const clave = `${aFen(e)}|${seriesRestantes}`;
  const entrada = ctx.tt.get(clave);
  if (entrada && entrada.profundidad >= seriesRestantes) {
    if (entrada.flag === 'exacta') return entrada.valor;
    if (entrada.flag === 'alfa' && entrada.valor <= alfa) return entrada.valor;
    if (entrada.flag === 'beta' && entrada.valor >= beta) return entrada.valor;
  }

  const esMax = e.pos.turn === ctx.colorIA;
  const jugadas = obtenerJugadasOrdenadas(e, ctx.pesos);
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
  candidatas?: JugadaCandidata[],
): ResultadoRaiz {
  const jugadas = candidatas ? [...candidatas] : obtenerJugadasOrdenadas(e, ctx.pesos);
  if (preferida) ponerPrimero(jugadas, preferida);

  // En la raíz conviene mirar un poco más ancho: es la decisión que más importa.
  const anchoRaiz = candidatas ? jugadas.length : Math.max(ctx.ancho, 8);
  const limite = limiteJugadas(e, jugadas.length, anchoRaiz);
  if (jugadas.length > limite) jugadas.length = limite;

  let mejorJugada: NormalMove | undefined;
  let mejorValor = -Infinity;
  let alfa = -Infinity;
  const beta = Infinity;
  let abortada = false;

  for (const { move, sig } of jugadas) {
    if (
      performance.now() >= ctx.deadline ||
      (ctx.nodosMax !== undefined && ctx.nodos >= ctx.nodosMax)
    ) {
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
    mejorValor = evaluarConPesos(primera.sig, ctx.colorIA, ctx.pesos);
  }

  return { jugada: mejorJugada, valor: mejorValor, abortada };
}

/**
 * Fase de prevención de mate: si la jugada elegida termina nuestra serie y
 * deja al rival un mate forzado en la suya, busca entre las alternativas
 * seguras y devuelve la mejor (con una búsqueda superficial si queda tiempo).
 */
function evitarMateRival(e: Estado, elegida: NormalMove, ctx: Contexto): NormalMove {
  if (!ctx.prevenirMate) return elegida;

  const sig = jugar(e, elegida, false);
  if (!hayAmenazaMate(sig, ctx)) return elegida;

  const seguras: JugadaCandidata[] = [];
  for (const candidata of obtenerJugadasOrdenadas(e, ctx.pesos)) {
    if (mismaJugada(candidata.move, elegida)) continue;
    if (!hayAmenazaMate(candidata.sig, ctx)) seguras.push(candidata);
  }

  // Si todas las jugadas permiten mate, no hay nada que prevenir.
  if (seguras.length === 0) return elegida;

  // El presupuesto reservado se usa aquí: profundidad 1 entre las seguras.
  ctx.deadline = ctx.deadlineTotal;
  const res = buscarRaiz(e, 1, ctx, undefined, seguras);
  return res.jugada ?? seguras[0].move;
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
  const prevenirMate = opciones.prevenirMate ?? true;
  const buscarMates = opciones.buscarMates ?? true;
  const silenciarLogs = opciones.silenciarLogs ?? false;
  const nodosMax = opciones.limiteNodos !== undefined ? Math.max(0, Math.floor(opciones.limiteNodos)) : undefined;
  const totalMs = Math.max(0, limiteMs);
  const reservaMateMs = prevenirMate ? Math.max(5, Math.floor(totalMs * 0.25)) : 0;
  const reservaMatePropioMs =
    buscarMates && totalMs > 0
      ? Math.min(1_000, totalMs, Math.max(1, Math.floor(totalMs * 0.15)))
      : 0;
  const deadlineTotal = inicio + totalMs;
  const pesos = combinarPesos(opciones.pesos ?? {});

  const ctx: Contexto = {
    colorIA: e.pos.turn,
    pesos,
    usarPoda,
    ancho,
    deadline: deadlineTotal - reservaMateMs,
    deadlineTotal,
    presupuestoMateMs: reservaMateMs,
    matePorJugadaMs: Math.max(5, Math.floor(reservaMateMs / 8)),
    prevenirMate,
    amenazasEvitadas: 0,
    cacheMate: new Map(),
    nodos: 0,
    nodosMax,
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
        amenazasDeMateEvitadas: 0,
        mateAStar: false,
        jugadasHastaMate: 0,
        nodosAStar: 0,
      },
    };
  }

  // Fase 1: antes de minimax, buscar un mate propio con A* (heurística Covering).
  // Si aparece, se devuelve directamente la primera jugada de la secuencia.
  let nodosAStar = 0;
  if (reservaMatePropioMs > 0) {
    const resMate = buscarMateAStar(e, { limiteMs: reservaMatePropioMs });
    nodosAStar = resMate.nodos;
    if (resMate.encontrado && resMate.camino.length > 0) {
      const tiempoMs = Number((performance.now() - inicio).toFixed(2));
      const stats: EstadisticasIA = {
        nodosVisitados: resMate.nodos,
        podasRealizadas: 0,
        tiempoMs,
        puntajeElegido: 100_000,
        profundidadAlcanzada: 0,
        posicionesUnicas: 0,
        abortada: false,
        amenazasDeMateEvitadas: 0,
        mateAStar: true,
        jugadasHastaMate: resMate.camino.length,
        nodosAStar,
      };
      if (!silenciarLogs) {
        console.log(
          `[IA Mate A* | Serie ${e.serie} (${e.hechas + 1}/${e.serie}) | ${resMate.camino.length} jugada(s)]`,
          stats,
        );
      }
      return { jugada: resMate.camino[0], stats };
    }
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

  // Fase de prevención de mate: solo actúa si la jugada elegida entrega el
  // turno al rival y este tiene un mate forzado en su serie.
  if (mejorJugada) {
    const prevenida = evitarMateRival(e, mejorJugada, ctx);
    if (!mismaJugada(prevenida, mejorJugada)) {
      mejorJugada = prevenida;
      mejorValor = evaluarConPesos(jugar(e, prevenida, false), ctx.colorIA, ctx.pesos);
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
    amenazasDeMateEvitadas: ctx.amenazasEvitadas,
    mateAStar: false,
    jugadasHastaMate: 0,
    nodosAStar,
  };

  if (!silenciarLogs) {
    console.log(
      `[IA ${usarPoda ? 'Alfa-Beta' : 'Sin Poda'} | Serie ${e.serie} (${e.hechas + 1}/${e.serie}) | Prof. ${profundidadAlcanzada}]`,
      stats,
    );
  }

  return { jugada: mejorJugada, stats };
}

export interface JugadaSerieIA {
  fenAntes: string;
  jugada: NormalMove;
  stats: EstadisticasIA;
}

/**
 * Calcula todas las jugadas que le quedan a la IA en su serie actual.
 *
 * Se detiene cuando el turno cambia (se completó la serie o un jaque la cortó)
 * o cuando la partida termina. `alCalcular` permite transmitir cada jugada en
 * cuanto está lista, sin esperar a que se calcule el resto de la serie.
 */
export function calcularSerieIA(
  e: Estado,
  profundidad = 2,
  opciones: OpcionesIA = {},
  alCalcular?: (item: JugadaSerieIA) => void,
): JugadaSerieIA[] {
  const colorSerie = e.pos.turn;
  let estado = e;
  const jugadas: JugadaSerieIA[] = [];

  while (!estado.resultado && estado.pos.turn === colorSerie) {
    const fenAntes = aFen(estado);
    const { jugada, stats } = elegirMejorJugada(estado, profundidad, true, opciones);
    if (!jugada) break;

    const item: JugadaSerieIA = { fenAntes, jugada, stats };
    jugadas.push(item);
    alCalcular?.(item);
    estado = jugar(estado, jugada, false);
  }

  return jugadas;
}
