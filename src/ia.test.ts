import { describe, expect, it } from 'vitest';
import { parseSan } from 'chessops/san';
import type { NormalMove } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import { buscarMateAStar, calcularSerieIA, elegirMejorJugada, evaluar, hayMateEnSerie } from './ia';
import { aFen, desdeFen, jugar, nuevaPartida } from './progresivo';

/**
 * Blancas (IA) con un caballo en c3 y un rey en g1; negras con rey en g8 y
 * peones en c6 y d5. Nxd5 gana un peón pero cxd5 recupera el caballo.
 * Blancas mueven 1 jugada (serie 1); negras responderán 2.
 */
const POSICION_CABALLO = '6k1/8/2p5/3p4/8/2N5/8/6K1 w - - 1 1 +0';

/**
 * Negras (IA) con serie 2: Nxg2 despeja la columna f y permite Qf1# en la
 * segunda jugada. En esa segunda jugada también hay una captura (Nxe3), que
 * el ordenamiento debe dejar pasar para encontrar el mate.
 */
const POSICION_MATE_EN_DOS = 'k3rq2/4p3/8/8/5n2/4P3/6PP/7K b - - 1 2 +0';

function uci(move?: NormalMove): string | undefined {
  return move ? `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ?? ''}` : undefined;
}

describe('IA: poda, profundidad y tiempo', () => {
  it('con y sin poda eligen la misma jugada', () => {
    const e = desdeFen(POSICION_CABALLO);
    const conPoda = elegirMejorJugada(e, 2, true, { limiteMs: 10_000, ancho: 6 });
    const sinPoda = elegirMejorJugada(e, 2, false, { limiteMs: 10_000, ancho: 6 });

    expect(conPoda.jugada).toBeDefined();
    expect(sinPoda.jugada).toBeDefined();
    expect(uci(conPoda.jugada)).toBe(uci(sinPoda.jugada));
    expect(conPoda.stats.profundidadAlcanzada).toBe(2);
    expect(sinPoda.stats.profundidadAlcanzada).toBe(2);
  }, 30_000);

  it('a profundidad 2 evita la captura que el rival recaptura', () => {
    const e = desdeFen(POSICION_CABALLO);

    // A profundidad 1 solo ve el peón ganado.
    const codiciosa = elegirMejorJugada(e, 1, true, { limiteMs: 5_000, ancho: 8 });
    expect(uci(codiciosa.jugada)).toBe('c3d5');

    // A profundidad 2 ve cxd5 y elige otra jugada (mover el caballo a salvo).
    const prudente = elegirMejorJugada(e, 2, true, { limiteMs: 10_000, ancho: 8 });
    expect(uci(prudente.jugada)).not.toBe('c3d5');
    expect(prudente.stats.profundidadAlcanzada).toBe(2);
    expect(prudente.stats.nodosVisitados).toBeGreaterThan(0);
    expect(prudente.stats.posicionesUnicas).toBeGreaterThan(0);
  }, 30_000);

  it('encuentra un mate en dos jugadas dentro de su serie', () => {
    const e = desdeFen(POSICION_MATE_EN_DOS);
    const { jugada, stats } = elegirMejorJugada(e, 2, true, { limiteMs: 5_000, ancho: 6 });

    expect(jugada).toBeDefined();
    expect(stats.puntajeElegido).toBe(100_000);
    expect(stats.mateAStar).toBe(true);
    expect(stats.jugadasHastaMate).toBe(2);
    expect(stats.nodosAStar).toBeGreaterThan(0);

    // La primera jugada deja un mate forzado en la jugada restante de la serie.
    const trasPrimera = jugar(e, jugada!);
    expect(buscarMateAStar(trasPrimera, { limiteMs: 1_000 }).encontrado).toBe(true);
  }, 15_000);

  it('respeta el límite de tiempo y devuelve una jugada legal', () => {
    const e = nuevaPartida();
    const inicio = performance.now();
    const { jugada, stats } = elegirMejorJugada(e, 2, true, { limiteMs: 50, ancho: 6 });
    const transcurrido = performance.now() - inicio;

    expect(jugada).toBeDefined();
    expect(transcurrido).toBeLessThan(2_000);
    expect(stats.tiempoMs).toBeLessThan(2_000);
    expect(() => jugar(e, jugada!)).not.toThrow();
  }, 10_000);

  it('respeta el límite de nodos de forma determinista', () => {
    const e = nuevaPartida();
    const a = elegirMejorJugada(e, 2, true, { limiteMs: 10_000, ancho: 6, limiteNodos: 64 });
    const b = elegirMejorJugada(e, 2, true, { limiteMs: 10_000, ancho: 6, limiteNodos: 64 });

    expect(a.jugada).toBeDefined();
    expect(uci(a.jugada)).toBe(uci(b.jugada));
    expect(a.stats.nodosVisitados).toBe(b.stats.nodosVisitados);
    expect(a.stats.nodosVisitados).toBeGreaterThanOrEqual(64);
    expect(a.stats.abortada).toBe(true);
    expect(() => jugar(e, a.jugada!)).not.toThrow();
  }, 10_000);

  it('jugar sin registro conserva la posición y las reglas', () => {
    let normal = nuevaPartida();
    let rapido = nuevaPartida();
    for (const txt of ['e4', 'e5', 'Nc6', 'Nf3', 'Bc4', 'd3']) {
      const a = parseSan(normal.pos, txt);
      const b = parseSan(rapido.pos, txt);
      if (!a || !b || !('from' in a) || !('from' in b)) throw new Error(`No se entiende ${txt}`);
      normal = jugar(normal, a as NormalMove);
      rapido = jugar(rapido, b as NormalMove, false);
      expect(aFen(rapido)).toBe(aFen(normal));
      expect(rapido.resultado).toEqual(normal.resultado);
    }
  });
});

describe('evaluación posicional', () => {
  it('valora el material y es simétrica respecto del color', () => {
    const e = desdeFen('4k3/8/8/8/8/8/8/4K2Q w - - 1 1 +0');
    expect(evaluar(e, 'white')).toBeGreaterThan(800);
    expect(evaluar(e, 'black')).toBeLessThan(-800);
    expect(evaluar(e, 'white')).toBe(-evaluar(e, 'black'));
  });

  it('valora más un peón cerca de coronar que uno en su fila inicial', () => {
    const inicial = desdeFen('4k3/8/8/8/8/8/P7/4K3 w - - 1 1 +0');
    const avanzado = desdeFen('4k3/P7/8/8/8/8/8/4K3 w - - 1 1 +0');
    expect(evaluar(avanzado, 'white') - evaluar(inicial, 'white')).toBeGreaterThan(100);
  });

  it('premia la seguridad del rey con escudo de peones', () => {
    const escudado = desdeFen('4k3/8/8/8/8/8/5PPP/6K1 w - - 1 1 +0');
    const expuesto = desdeFen('4k3/8/8/8/4K3/8/5PPP/8 w - - 1 1 +0');
    expect(evaluar(escudado, 'white')).toBeGreaterThan(evaluar(expuesto, 'white'));
  });

  it('premia desarrollar piezas menores fuera de la fila inicial', () => {
    const desarrolladas = desdeFen('4k3/8/8/8/8/2N2N2/8/4K3 w - - 1 1 +0');
    const sinDesarrollar = desdeFen('4k3/8/8/8/8/8/8/4K1NN w - - 1 1 +0');
    expect(evaluar(desarrolladas, 'white')).toBeGreaterThan(evaluar(sinDesarrollar, 'white'));
  });

  it('da un bono moderado por jaque, menor que un peón', () => {
    const enJaque = desdeFen('4k3/8/8/8/8/8/4R3/4K3 b - - 1 1 +0');
    const sinJaque = desdeFen('4k3/8/8/8/8/8/R7/4K3 b - - 1 1 +0');
    const diferencia = evaluar(enJaque, 'white') - evaluar(sinJaque, 'white');

    expect(diferencia).toBeGreaterThan(0);
    expect(diferencia).toBeLessThan(100);
    expect(evaluar(enJaque, 'white')).toBe(-evaluar(enJaque, 'black'));
  });
});

describe('prevención de mate (fase 3)', () => {
  it('detecta un mate dentro de la serie actual', () => {
    const e = desdeFen(POSICION_MATE_EN_DOS);
    const res = buscarMateAStar(e, { limiteMs: 5_000 });
    expect(res.encontrado).toBe(true);
    expect(res.camino).toHaveLength(2);
    expect(hayMateEnSerie(e, 5_000)).toBe(true);
  });

  it('no inventa mates donde no los hay', () => {
    expect(hayMateEnSerie(desdeFen(POSICION_CABALLO), 1_000)).toBe(false);
  });

  it('evita una jugada que permite mate al rival en su próxima serie', () => {
    // Negras (IA) están en la última jugada de su serie. axb6 gana un caballo,
    // pero deja la última fila sin escape: Re8#. h6 (u otra jugada que abra
    // h7) evita el mate.
    const e = desdeFen('6k1/p4ppp/1N6/8/8/8/8/4R1K1 b - - 1 2 +1');

    const codiciosa = elegirMejorJugada(e, 1, true, {
      limiteMs: 2_000,
      ancho: 6,
      prevenirMate: false,
    });
    expect(uci(codiciosa.jugada)).toBe('a7b6');

    const segura = elegirMejorJugada(e, 1, true, {
      limiteMs: 2_000,
      ancho: 6,
      prevenirMate: true,
    });
    expect(uci(segura.jugada)).not.toBe('a7b6');
    expect(segura.jugada).toBeDefined();
    expect(hayMateEnSerie(jugar(e, segura.jugada!), 1_000)).toBe(false);
    expect(segura.stats.amenazasDeMateEvitadas).toBeGreaterThan(0);
  }, 30_000);
});

describe('serie completa de la IA (fase 4)', () => {
  it('calcula todas las jugadas de la serie hasta cambiar de turno', () => {
    const e = desdeFen('4k3/4p3/8/8/8/8/4P3/4K3 b - - 1 2 +0');
    const avisos: string[] = [];
    const jugadas = calcularSerieIA(e, 1, { limiteMs: 3_000, ancho: 4 }, item => {
      avisos.push(item.fenAntes);
    });

    expect(jugadas).toHaveLength(2);
    expect(avisos).toEqual(jugadas.map(j => j.fenAntes));

    let estado = e;
    for (const item of jugadas) {
      expect(item.fenAntes).toBe(aFen(estado));
      estado = jugar(estado, item.jugada);
    }
    expect(estado.pos.turn).toBe('white');
    expect(estado.hechas).toBe(0);
    expect(estado.serie).toBe(3);
  }, 30_000);
});
