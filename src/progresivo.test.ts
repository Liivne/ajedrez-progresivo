import { describe, expect, it } from 'vitest';
import { parseSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { parseSquare, parseUci } from 'chessops/util';
import {
  aFen,
  desdeFen,
  destinos,
  type Estado,
  JugadaIlegal,
  jugar,
  notacion,
  nuevaPartida,
} from './progresivo';

/** Juega jugadas en SAN ("Nf3") o UCI ("e5d6"). */
function j(e: Estado, ...jugadas: string[]): Estado {
  for (const txt of jugadas) {
    const move = /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(txt) ? parseUci(txt) : parseSan(e.pos, txt);
    if (!move || !('from' in move)) throw new Error(`No se entiende la jugada ${txt}`);
    e = jugar(e, move as NormalMove);
  }
  return e;
}

const puedeIr = (e: Estado, desde: string, hasta: string) =>
  destinos(e).get(parseSquare(desde)!)?.has(parseSquare(hasta)!) ?? false;

describe('series', () => {
  it('blancas 1, negras 2, blancas 3', () => {
    let e = nuevaPartida();
    expect([e.pos.turn, e.serie, e.hechas]).toEqual(['white', 1, 0]);
    e = j(e, 'e4');
    expect([e.pos.turn, e.serie, e.hechas]).toEqual(['black', 2, 0]);
    e = j(e, 'e5');
    expect([e.pos.turn, e.serie, e.hechas]).toEqual(['black', 2, 1]);
    e = j(e, 'Nc6');
    expect([e.pos.turn, e.serie, e.hechas]).toEqual(['white', 3, 0]);
  });

  it('el mate pastor progresivo se anota con un número por serie', () => {
    const e = j(nuevaPartida(), 'e4', 'e5', 'Nf6', 'Bc4', 'Qh5', 'Qxf7');
    expect(e.resultado).toEqual({ ganador: 'white', motivo: 'mate' });
    expect(notacion(e)).toBe('1.e4 2.e5 Nf6 3.Bc4 Qh5 Qxf7#');
    expect(destinos(e).size).toBe(0);
  });

  it('a mitad de serie no se pueden mover piezas del rival', () => {
    const e = j(nuevaPartida(), 'e4', 'e5');
    expect(() => j(e, 'Nf3')).toThrow(); // le sigue tocando a negras
    expect(() => jugar(e, { from: parseSquare('g1')!, to: parseSquare('f3')! })).toThrow(JugadaIlegal);
  });
});

describe('jaque (regla escocesa)', () => {
  it('dar jaque termina la serie y el rival recibe su serie completa', () => {
    const e = j(nuevaPartida(), 'e4', 'e5', 'd6', 'Bb5');
    expect([e.pos.turn, e.serie, e.hechas]).toEqual(['black', 4, 0]);
    const serie3 = e.historial[2];
    expect(serie3.sans).toEqual(['Bb5+']);
    expect(serie3.cortadaPorJaque).toBe(true);
  });

  it('el jaque se esquiva en la primera jugada de la serie', () => {
    const e = j(nuevaPartida(), 'e4', 'e5', 'd6', 'Bb5');
    expect(e.pos.isCheck()).toBe(true);
    // Solo valen las jugadas que tapan o mueven el rey.
    expect(puedeIr(e, 'a7', 'a6')).toBe(false);
    expect(puedeIr(e, 'c7', 'c6')).toBe(true);
    const tras = j(e, 'c6');
    expect([tras.pos.turn, tras.hechas, tras.pos.isCheck()]).toEqual(['black', 1, false]);
  });

  it('la jugada que esquiva el jaque y da jaque también corta la serie', () => {
    // Negras en jaque por la torre de g8; Rxg8 la come desde a8 y queda mirando al rey de g1.
    const e = desdeFen('r5Rk/8/8/8/8/8/8/6K1 b - - 1 4 +0');
    expect(e.pos.isCheck()).toBe(true);
    const tras = j(e, 'Rxg8');
    expect([tras.pos.turn, tras.serie, tras.hechas]).toEqual(['white', 5, 0]);
    expect(tras.historial[0]).toMatchObject({ sans: ['Rxg8+'], cortadaPorJaque: true });
  });

  it('mate progresivo: en jaque y sin forma de esquivarlo al empezar la serie', () => {
    const e = desdeFen('6k1/5ppp/8/8/8/8/8/R5K1 w - - 1 5 +4');
    const tras = j(e, 'Ra8');
    expect(tras.resultado).toEqual({ ganador: 'white', motivo: 'mate' });
    expect(notacion(tras)).toBe('5.Ra8#');
  });
});

describe('captura al paso', () => {
  // Blancas dejan un peón en e5; negras juegan d5 en algún momento de su serie de 4.
  const base = () => j(nuevaPartida(), 'e4', 'a6', 'a5', 'e5', 'Nc3', 'Nf3');

  it('vale en la primera jugada de la serie, aunque el avance doble no fuera la última jugada', () => {
    const e = j(base(), 'd5', 'h6', 'h5', 'Ra6');
    expect(aFen(e).split(' ')[3]).toBe('d6');
    expect(puedeIr(e, 'e5', 'd6')).toBe(true);
    const tras = j(e, 'e5d6');
    expect(tras.pos.board.get(parseSquare('d5')!)).toBeUndefined();
    expect(tras.historial.at(-1)!.sans).toEqual(['exd6']);
  });

  it('no vale desde la segunda jugada de la serie', () => {
    const e = j(base(), 'd5', 'h6', 'h5', 'Ra6', 'a3');
    expect(puedeIr(e, 'e5', 'd6')).toBe(false);
  });

  it('no vale si el peón siguió avanzando en la misma serie', () => {
    const e = j(base(), 'd5', 'd4', 'h6', 'h5');
    expect(aFen(e).split(' ')[3]).toBe('-');
    expect(puedeIr(e, 'e5', 'd6')).toBe(false);
  });

  it('acepta varios peones capturables a la vez', () => {
    const e = j(nuevaPartida(), 'e4', 'a6', 'a5', 'e5', 'd4', 'd5', 'f5', 'c5', 'h6', 'h5');
    expect(aFen(e).split(' ')[3]).toBe('f6c6');
    expect(puedeIr(e, 'e5', 'f6')).toBe(true);
    expect(puedeIr(e, 'd5', 'c6')).toBe(true);
  });
});

describe('tablas', () => {
  it('ahogado a mitad de serie', () => {
    const e = desdeFen('8/8/p7/8/P7/6p1/5k2/7K w - - 1 3 +0');
    const tras = j(e, 'a5');
    expect(tras.hechas).toBe(1);
    expect(tras.resultado).toEqual({ motivo: 'ahogado' });
  });

  it('diez series seguidas sin capturas ni peones', () => {
    const casi = desdeFen('4k3/8/8/8/8/8/8/R3K3 w - - 9 21 +20');
    expect(j(casi, 'Ra2').resultado).toBeUndefined();
    const ya = desdeFen('4k3/8/8/8/8/8/8/R3K3 w - - 10 21 +20');
    expect(j(ya, 'Ra2').resultado).toEqual({ motivo: 'diez-series' });
  });

  it('una captura o un movimiento de peón reinicia la cuenta', () => {
    const e = desdeFen('4k3/8/8/8/8/8/P7/R3K3 w - - 10 21 +19');
    const tras = j(e, 'a3', 'Ra2');
    expect(tras.resultado).toBeUndefined();
    expect(tras.sinProgreso).toBe(1);
  });
});

describe('FEN extendido', () => {
  it('posición inicial y tras 1.e4', () => {
    expect(aFen(nuevaPartida())).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 1 1 +0');
    expect(aFen(j(nuevaPartida(), 'e4'))).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 1 2 +0');
  });

  it('ida y vuelta a mitad de serie', () => {
    const e = j(nuevaPartida(), 'e4', 'e5', 'd6', 'Nf3', 'Nc3');
    const fen = aFen(e);
    expect(fen.endsWith(' 3 +2')).toBe(true);
    expect(aFen(desdeFen(fen))).toBe(fen);
  });

  it('rechaza series y contadores imposibles', () => {
    expect(() => desdeFen('4k3/8/8/8/8/8/8/R3K3 w - - 1 3 +3')).toThrow();
    expect(() => desdeFen('4k3/8/8/8/8/8/8/R3K3 w - - 1 0 +0')).toThrow();
  });
});
