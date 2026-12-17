import { describe, expect, it } from 'vitest';
import type { Color, NormalMove } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import {
  calcularSerieIA,
  caracteristicasEvaluacion,
  combinarPesos,
  DIMENSIONES_EVALUACION,
  evaluar,
  NUM_DIMENSIONES_EVALUACION,
  PESOS_POR_DEFECTO,
  pesosAJSON,
  pesosAVector,
  pesosDesdeJSON,
  vectorAPesos,
  type PesosEvaluacionParcial,
} from './ia';
import { aFen, desdeFen, jugar, nuevaPartida, type Estado } from './progresivo';

function uci(move?: NormalMove): string | undefined {
  return move ? `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ?? ''}` : undefined;
}

function productoEscalar(a: readonly number[], b: readonly number[]): number {
  let suma = 0;
  for (let i = 0; i < a.length; i++) suma += a[i] * b[i];
  return suma;
}

const POSICIONES: Estado[] = [
  nuevaPartida(),
  desdeFen('4k3/8/8/8/8/8/8/4K2Q w - - 1 1 +0'),
  desdeFen('4k3/8/8/8/8/2N2N2/8/4K3 w - - 1 1 +0'),
  desdeFen('4k3/8/8/8/8/8/5PPP/6K1 w - - 1 1 +0'),
  desdeFen('4k3/8/8/8/4K3/8/5PPP/8 w - - 1 1 +0'),
  desdeFen('4k3/8/8/8/8/8/4R3/4K3 b - - 1 1 +0'),
  desdeFen('4k3/8/8/8/8/8/3PP3/4K3 w - - 1 1 +0'),
  desdeFen('4k3/8/8/8/8/8/8/2B1KB2 w - - 1 1 +0'),
];

const PESOS_PERSONALIZADOS: PesosEvaluacionParcial = {
  valorPieza: { pawn: 120, knight: 280 },
  bonoAvancePeon: [0, 2, 8, 18, 35, 60, 100],
  bonoParejaAlfiles: 35,
  penalizacionDesarrollo: 4,
  bonoPeonCentral: 15,
  bonoEscudoRey: 20,
  penalizacionReyExpuesto: 5,
  bonoJaque: 75,
};

describe('pesos de evaluación configurables', () => {
  it('el producto de características por pesos coincide con evaluar (defaults y custom)', () => {
    const vectorDefault = pesosAVector(PESOS_POR_DEFECTO);
    const vectorCustom = pesosAVector(combinarPesos(PESOS_PERSONALIZADOS));
    expect(DIMENSIONES_EVALUACION).toHaveLength(18);
    expect(NUM_DIMENSIONES_EVALUACION).toBe(18);
    expect(vectorDefault).toHaveLength(18);
    expect(vectorCustom).toHaveLength(18);

    for (const estado of POSICIONES) {
      if (estado.resultado) continue;
      for (const color of ['white', 'black'] as const) {
        const caracteristicas = caracteristicasEvaluacion(estado, color);
        expect(caracteristicas).toHaveLength(18);
        expect(productoEscalar(caracteristicas, vectorDefault)).toBeCloseTo(
          evaluar(estado, color),
          6,
        );
        expect(productoEscalar(caracteristicas, vectorCustom)).toBeCloseTo(
          evaluar(estado, color, PESOS_PERSONALIZADOS),
          6,
        );
        expect(
          evaluar(estado, color, PESOS_PERSONALIZADOS) +
            evaluar(estado, color === 'white' ? 'black' : 'white', PESOS_PERSONALIZADOS),
        ).toBe(0);
      }
    }
  });

  it('combinarPesos completa los campos parciales sin mutar los defaults', () => {
    const combinados = combinarPesos({
      valorPieza: { pawn: 150 },
      bonoAvancePeon: [0, 1, 2],
      bonoJaque: 0,
    });

    expect(combinados.valorPieza.pawn).toBe(150);
    expect(combinados.valorPieza.queen).toBe(PESOS_POR_DEFECTO.valorPieza.queen);
    expect(combinados.bonoAvancePeon).toEqual([0, 1, 2, 26, 48, 82, 140]);
    expect(combinados.bonoJaque).toBe(0);
    expect(PESOS_POR_DEFECTO.valorPieza.pawn).toBe(100);
    expect(combinados).not.toBe(PESOS_POR_DEFECTO);
  });

  it('convierte pesos a vector y viceversa, y serializa/deserializa JSON', () => {
    const pesos = combinarPesos(PESOS_PERSONALIZADOS);
    const vector = pesosAVector(pesos);
    expect(vectorAPesos(vector)).toEqual(pesos);

    const desdeJson = pesosDesdeJSON(pesosAJSON(pesos));
    expect(desdeJson).toEqual(pesos);

    expect(pesosDesdeJSON('{}')).toEqual(PESOS_POR_DEFECTO);
    expect(pesosDesdeJSON(JSON.stringify({ valorPieza: { pawn: 77 }, bonoJaque: 3 }))).toEqual(
      combinarPesos({ valorPieza: { pawn: 77 }, bonoJaque: 3 }),
    );

    expect(() => pesosDesdeJSON('no es json')).toThrow();
    expect(() => pesosDesdeJSON('[]')).toThrow();
    expect(() => pesosDesdeJSON('{"bonoJaque":"alto"}')).toThrow();
    expect(() => pesosDesdeJSON('{"valorPieza":{"pawn":null}}')).toThrow();
  });

  it('usa los pesos personalizados en calcularSerieIA y cambia la jugada elegida', () => {
    const estado = desdeFen('4k3/8/8/8/8/8/4P3/4K3 w - - 1 1 +0');
    const opcionesBase = {
      limiteMs: 1_500,
      ancho: 20,
      buscarMates: false,
      prevenirMate: false,
    } as const;

    const porDefecto = calcularSerieIA(estado, 1, opcionesBase);
    expect(porDefecto).toHaveLength(1);
    expect(uci(porDefecto[0].jugada)).toBe('e2e4');

    const pesos = { bonoAvancePeon: [0, 4, 100, 0, 0, 0, 0] };
    const personalizado = calcularSerieIA(estado, 1, { ...opcionesBase, pesos });
    expect(personalizado).toHaveLength(1);
    expect(uci(personalizado[0].jugada)).toBe('e2e3');

    const trasJugada = jugar(estado, personalizado[0].jugada, false);
    expect(personalizado[0].stats.puntajeElegido).toBeCloseTo(
      evaluar(trasJugada, 'white', pesos),
      6,
    );
    expect(aFen(trasJugada)).not.toBe(aFen(estado));
  });

  it('los pesos por defecto conservan la evaluación histórica', () => {
    const estado = desdeFen('4k3/8/8/8/8/8/8/4K2Q w - - 1 1 +0');
    const color: Color = 'white';
    expect(evaluar(estado, color)).toBeGreaterThan(800);
    expect(evaluar(estado, color, PESOS_POR_DEFECTO)).toBe(evaluar(estado, color));
  });
});
