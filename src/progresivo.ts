/**
 * Ajedrez progresivo, variante escocesa.
 *
 * Los movimientos legales del ajedrez normal los resuelve chessops; todo lo
 * que define la variante (series, cortes por jaque, al paso múltiple, tablas)
 * vive en este archivo.
 *
 * Reglas (https://es.wikipedia.org/wiki/Ajedrez_progresivo):
 * - La serie N tiene N jugadas: blancas 1, negras 2, blancas 3, ...
 * - Un jaque termina la serie en el acto; la serie siguiente del rival es completa.
 * - El jaque se esquiva en la primera jugada de la serie; si no se puede, es mate.
 * - Al paso: solo en la primera jugada de la serie, contra un peón que avanzó dos
 *   casillas durante la serie anterior y no se movió más.
 * - Sin jugadas legales y sin jaque, en cualquier momento de la serie: tablas (ahogado).
 * - Diez series seguidas sin capturas ni movimientos de peón: tablas.
 *
 * chessops cambia el turno en cada `play`; aquí se lo devolvemos al jugador
 * mientras le queden jugadas en la serie.
 */
import { Chess } from 'chessops/chess';
import { makeBoardFen, makeCastlingFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { SquareSet } from 'chessops/squareSet';
import { pawnAttacks } from 'chessops/attacks';
import type { Color, Move, NormalMove, Square, SquareName } from 'chessops/types';
import { makeSquare, opposite, parseSquare } from 'chessops/util';

export type MotivoFin = 'mate' | 'ahogado' | 'diez-series' | 'material';

export interface Resultado {
  ganador?: Color;
  motivo: MotivoFin;
}

export interface SerieJugada {
  numero: number;
  color: Color;
  sans: string[];
  /** La serie terminó antes de tiempo porque se dio jaque. */
  cortadaPorJaque: boolean;
}

export interface Estado {
  /** Posición; `pos.turn` es siempre el jugador que está moviendo su serie. */
  readonly pos: Chess;
  /** Número de la serie en curso, que es también su largo. */
  readonly serie: number;
  /** Jugadas ya hechas en la serie en curso. */
  readonly hechas: number;
  /**
   * Casillas donde están los peones que avanzaron dos en la serie más reciente y no
   * se movieron después. Si `hechas === 0` son peones del rival, capturables al paso
   * en esta jugada. Si `hechas > 0` son peones propios que el rival podrá capturar
   * al paso en su próxima serie.
   */
  readonly dobles: readonly Square[];
  /** Series seguidas sin captura ni movimiento de peón, contando la actual si aún no tiene. */
  readonly sinProgreso: number;
  readonly historial: readonly SerieJugada[];
  readonly ultima?: NormalMove;
  readonly resultado?: Resultado;
}

export const SERIES_SIN_PROGRESO_PARA_TABLAS = 10;

export function nuevaPartida(): Estado {
  return { pos: Chess.default(), serie: 1, hechas: 0, dobles: [], sinProgreso: 1, historial: [] };
}

/** La casilla que salta un peón de `color` que avanzó dos y quedó en `peon`. */
const casillaSaltada = (peon: Square, color: Color): Square => (color === 'white' ? peon - 8 : peon + 8);

/** Capturas al paso legales en este momento, con la casilla de captura que hay que fijar en chessops. */
function capturasAlPaso(e: Estado): { move: NormalMove; epSquare: Square }[] {
  if (e.hechas !== 0 || e.resultado) return [];
  const yo = e.pos.turn;
  const rival = opposite(yo);
  const res: { move: NormalMove; epSquare: Square }[] = [];
  for (const peon of e.dobles) {
    const pieza = e.pos.board.get(peon);
    if (!pieza || pieza.color !== rival || pieza.role !== 'pawn') continue;
    const destino = casillaSaltada(peon, rival);
    if (e.pos.board.occupied.has(destino)) continue;
    const conEp = e.pos.clone();
    conEp.epSquare = destino;
    const ctx = conEp.ctx();
    for (const desde of pawnAttacks(rival, destino).intersect(e.pos.board.pieces(yo, 'pawn'))) {
      if (conEp.dests(desde, ctx).has(destino)) res.push({ move: { from: desde, to: destino }, epSquare: destino });
    }
  }
  return res;
}

/** Destinos legales por casilla de origen (sin promociones desglosadas). */
export function destinos(e: Estado): Map<Square, SquareSet> {
  const res = new Map<Square, SquareSet>();
  if (e.resultado) return res;
  const ctx = e.pos.ctx();
  for (const desde of e.pos.board[e.pos.turn]) {
    const d = e.pos.dests(desde, ctx);
    if (d.nonEmpty()) res.set(desde, d);
  }
  for (const { move } of capturasAlPaso(e)) res.set(move.from, (res.get(move.from) ?? SquareSet.empty()).with(move.to));
  return res;
}

/** Lo mismo que `destinos`, con nombres de casilla, en el formato que espera chessground. */
export function destinosParaTablero(e: Estado): Map<SquareName, SquareName[]> {
  const res = new Map<SquareName, SquareName[]>();
  for (const [desde, d] of destinos(e)) {
    const nombres = [...d].map(makeSquare);
    // chessops enroca como "rey a torre"; chessground acepta además el rey a g1/c1.
    if (e.pos.board.get(desde)?.role === 'king') {
      for (const torre of d) {
        const lado = enroque(e, { from: desde, to: torre });
        if (lado) nombres.push(makeSquare(lado.reyA));
      }
    }
    res.set(makeSquare(desde), nombres);
  }
  return res;
}

/** Si `move` es un enroque en formato rey→torre, la casilla donde termina el rey. */
function enroque(e: Estado, move: NormalMove): { reyA: Square } | undefined {
  const torre = e.pos.board.get(move.to);
  if (torre?.role !== 'rook' || torre.color !== e.pos.turn) return undefined;
  const fila = move.from & ~7;
  return { reyA: fila + (move.to > move.from ? 6 : 2) };
}

/** Convierte un enroque hecho en el tablero (rey a g1/c1) al formato de chessops (rey a torre). */
export function normalizarEnroque(e: Estado, move: NormalMove): NormalMove {
  const pieza = e.pos.board.get(move.from);
  if (pieza?.role !== 'king' || Math.abs(move.to - move.from) !== 2) return move;
  const lado = move.to > move.from ? 'h' : 'a';
  const torre = (move.from & ~7) + (lado === 'h' ? 7 : 0);
  return destinos(e).get(move.from)?.has(torre) ? { from: move.from, to: torre } : move;
}

export function hayJugadas(e: Estado): boolean {
  return destinos(e).size > 0;
}

export function esPromocion(e: Estado, move: NormalMove): boolean {
  const pieza = e.pos.board.get(move.from);
  if (pieza?.role !== 'pawn') return false;
  const fila = move.to >> 3;
  return fila === 0 || fila === 7;
}

export function esLegal(e: Estado, move: NormalMove): boolean {
  if (!destinos(e).get(move.from)?.has(move.to)) return false;
  return esPromocion(e, move) ? !!move.promotion && move.promotion !== 'pawn' && move.promotion !== 'king' : !move.promotion;
}

export class JugadaIlegal extends Error {}

/**
 * Juega `move` y devuelve el estado siguiente. No modifica `e`.
 *
 * `registrar = false` omite la notación SAN y el historial: es el modo que usa
 * la IA para buscar, donde solo importan la posición y las reglas.
 */
export function jugar(e: Estado, move: NormalMove, registrar = true): Estado {
  if (e.resultado) throw new JugadaIlegal('La partida ya terminó');
  if (!esLegal(e, move)) throw new JugadaIlegal(`Jugada ilegal: ${makeSquare(move.from)}${makeSquare(move.to)}`);

  const yo = e.pos.turn;
  const rival = opposite(yo);
  const alPaso = capturasAlPaso(e).find(c => c.move.from === move.from && c.move.to === move.to);

  const pos = e.pos.clone();
  pos.epSquare = alPaso?.epSquare;
  const pieza = pos.board.get(move.from)!;
  const capturada = pos.board.get(move.to);
  const captura = !!alPaso || (!!capturada && capturada.color === rival);
  const sanBase = registrar ? makeSan(pos, move).replace(/[+#]$/, '') : '';
  pos.play(move);
  pos.epSquare = undefined;

  // Tras `play`, chessops deja el turno al rival: `isCheck` mira al rey rival.
  const daJaque = pos.isCheck();
  const hechas = e.hechas + 1;
  const finSerie = daJaque || hechas === e.serie;
  const progreso = captura || pieza.role === 'pawn';

  let dobles = e.hechas === 0 ? [] : e.dobles.filter(s => s !== move.from);
  if (pieza.role === 'pawn' && Math.abs(move.to - move.from) === 16) dobles = [...dobles, move.to];

  let historial: readonly SerieJugada[] = e.historial;
  let actual: SerieJugada | undefined;
  if (registrar) {
    const previa = e.historial[e.historial.length - 1];
    const continua = e.hechas > 0 && previa?.numero === e.serie;
    const sansPrevias = continua ? (previa?.sans ?? []) : [];
    const nuevoHistorial = continua ? e.historial.slice(0, -1) : [...e.historial];
    actual = {
      numero: e.serie,
      color: yo,
      sans: [...sansPrevias, sanBase],
      cortadaPorJaque: daJaque && hechas < e.serie,
    };
    nuevoHistorial.push(actual);
    historial = nuevoHistorial;
  }

  let sig: Estado;
  if (finSerie) {
    pos.turn = rival;
    sig = {
      pos,
      serie: e.serie + 1,
      hechas: 0,
      dobles,
      sinProgreso: progreso ? 1 : e.sinProgreso + 1,
      historial,
      ultima: move,
    };
  } else {
    pos.turn = yo;
    sig = { pos, serie: e.serie, hechas, dobles, sinProgreso: progreso ? 0 : e.sinProgreso, historial, ultima: move };
  }

  const resultado = evaluarFin(sig, finSerie);
  if (resultado) sig = { ...sig, resultado };
  if (registrar && actual) {
    actual.sans[actual.sans.length - 1] = sanBase + (resultado?.motivo === 'mate' ? '#' : daJaque ? '+' : '');
  }
  return sig;
}

function evaluarFin(e: Estado, empiezaSerie: boolean): Resultado | undefined {
  const piezas = e.pos.board.occupied;
  if (piezas.size() === 2) return { motivo: 'material' }; // solo quedan los reyes
  if (!hayJugadas(e)) {
    if (e.pos.isCheck()) return { ganador: opposite(e.pos.turn), motivo: 'mate' };
    return { motivo: 'ahogado' };
  }
  // `sinProgreso` cuenta la serie que empieza; las completas sin progreso son una menos.
  if (empiezaSerie && e.sinProgreso - 1 >= SERIES_SIN_PROGRESO_PARA_TABLAS) return { motivo: 'diez-series' };
  return undefined;
}

/** "1.e4 2.e5 Nf6 3.Bc4 Qh5 Qxf7#": un número por serie, como se anota el progresivo. */
export function notacion(e: Estado): string {
  return e.historial.map(s => `${s.numero}.${s.sans.join(' ')}`).join(' ');
}

/**
 * FEN extendido del progresivo:
 *   <tablero> <turno> <enroques> <al paso> <sin progreso> <serie> +<hechas>
 * - <al paso>: casillas saltadas por los peones de `dobles`, concatenadas ("e3d6"), o "-".
 * - <sin progreso>: `Estado.sinProgreso`.
 * - <serie>: número (y largo) de la serie en curso; reemplaza al número de jugada.
 * - +<hechas>: jugadas ya hechas en la serie.
 */
export function aFen(e: Estado): string {
  const colorDobles = e.hechas === 0 ? opposite(e.pos.turn) : e.pos.turn;
  const ep = e.dobles.map(s => makeSquare(casillaSaltada(s, colorDobles))).join('') || '-';
  return [
    makeBoardFen(e.pos.board),
    e.pos.turn === 'white' ? 'w' : 'b',
    makeCastlingFen(e.pos.board, e.pos.castles.castlingRights),
    ep,
    e.sinProgreso,
    e.serie,
    `+${e.hechas}`,
  ].join(' ');
}

export function desdeFen(fen: string): Estado {
  const partes = fen.trim().split(/\s+/);
  if (partes.length < 4) throw new Error('El FEN necesita al menos tablero, turno, enroques y al paso');
  const [tablero, turno, enroques, ep, sinProg = '1', serieTxt = '1', hechasTxt = '+0'] = partes;
  const setup = parseFen(`${tablero} ${turno} ${enroques} - 0 1`).unwrap(
    s => s,
    err => {
      throw new Error(`FEN inválido: ${err.message}`);
    },
  );
  const pos = Chess.fromSetup(setup).unwrap(
    p => p,
    err => {
      throw new Error(`Posición inválida: ${err.message}`);
    },
  );
  const serie = Number(serieTxt);
  const hechas = Number(hechasTxt.replace(/^\+/, ''));
  const sinProgreso = Number(sinProg);
  if (!Number.isInteger(serie) || serie < 1) throw new Error('La serie debe ser un entero mayor o igual a 1');
  if (!Number.isInteger(hechas) || hechas < 0 || hechas >= serie) throw new Error('Las jugadas hechas deben estar entre 0 y serie − 1');
  if (!Number.isInteger(sinProgreso) || sinProgreso < 0) throw new Error('El contador sin progreso debe ser un entero ≥ 0');
  if (hechas > 0 && pos.isCheck()) throw new Error('A mitad de serie el jugador no puede estar en jaque');

  const colorDobles = hechas === 0 ? opposite(pos.turn) : pos.turn;
  const dobles: Square[] = [];
  if (ep !== '-') {
    for (const nombre of ep.match(/../g) ?? []) {
      const saltada = parseSquare(nombre);
      if (saltada === undefined) throw new Error(`Casilla al paso inválida: ${nombre}`);
      const peon = colorDobles === 'white' ? saltada + 8 : saltada - 8;
      const pieza = pos.board.get(peon);
      if (pieza?.role !== 'pawn' || pieza.color !== colorDobles) throw new Error(`No hay peón que haya saltado ${nombre}`);
      dobles.push(peon);
    }
  }

  const e: Estado = { pos, serie, hechas, dobles, sinProgreso, historial: [] };
  const resultado = evaluarFin(e, hechas === 0);
  return resultado ? { ...e, resultado } : e;
}

export type { Move };
