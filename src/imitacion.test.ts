import { describe, expect, it } from 'vitest';
import type { NormalMove } from 'chessops/types';
import { makeSquare } from 'chessops/util';
import {
  calcularSerieIA,
  NUM_DIMENSIONES_EVALUACION,
  PESOS_POR_DEFECTO,
  pesosAJSON,
  pesosDesdeJSON,
} from './ia';
import {
  entrenarPesosImitacion,
  generarEjemplosAutojuego,
  generarEjemplosImitacion,
  precisionImitacion,
} from './imitacion';
import { aFen, desdeFen, jugar, nuevaPartida } from './progresivo';

function uci(move?: NormalMove): string | undefined {
  return move ? `${makeSquare(move.from)}${makeSquare(move.to)}${move.promotion ?? ''}` : undefined;
}

const POSICION_PEON = '4k3/8/8/8/8/8/4P3/4K3 w - - 1 1 +0';
const OPCIONES_RAPIDAS = {
  limiteMs: 300,
  ancho: 20,
  buscarMates: false,
  prevenirMate: false,
} as const;

describe('aprendizaje por imitación', () => {
  it('genera ejemplos deterministas con la jugada del experto y alternativas', () => {
    const estados = [nuevaPartida(), desdeFen(POSICION_PEON)];
    const opciones = {
      profundidadExperta: 1,
      maxAlternativas: 5,
      semilla: 42,
      opcionesIA: OPCIONES_RAPIDAS,
    } as const;

    const primera = generarEjemplosImitacion(estados, opciones);
    const segunda = generarEjemplosImitacion(estados, opciones);

    expect(primera).toEqual(segunda);
    expect(primera).toHaveLength(2);
    expect(primera.map(e => e.fen)).toEqual(estados.map(aFen));

    for (let i = 0; i < primera.length; i++) {
      const ejemplo = primera[i];
      expect(ejemplo.caracteristicasExperta).toHaveLength(NUM_DIMENSIONES_EVALUACION);
      expect(ejemplo.caracteristicasAlternativas.length).toBeGreaterThan(0);
      expect(ejemplo.caracteristicasAlternativas.length).toBeLessThanOrEqual(5);
      for (const alternativa of ejemplo.caracteristicasAlternativas) {
        expect(alternativa).toHaveLength(NUM_DIMENSIONES_EVALUACION);
      }
      expect(() => jugar(estados[i], ejemplo.jugadaExperta, false)).not.toThrow();
    }
  });

  it('el autojuego con semilla fija es reproducible', () => {
    const opciones = {
      partidas: 1,
      maxSeries: 2,
      maxEjemplos: 2,
      exploracion: 0.5,
      semilla: 11,
      profundidadExperta: 1,
      maxAlternativas: 2,
      opcionesIA: OPCIONES_RAPIDAS,
    } as const;

    const primera = generarEjemplosAutojuego(opciones);
    const segunda = generarEjemplosAutojuego(opciones);

    expect(primera).toEqual(segunda);
    expect(primera.length).toBeGreaterThan(0);
    expect(primera.length).toBeLessThanOrEqual(2);
    for (const ejemplo of primera) {
      expect(ejemplo.caracteristicasExperta).toHaveLength(NUM_DIMENSIONES_EVALUACION);
      expect(ejemplo.caracteristicasAlternativas.length).toBeGreaterThan(0);
    }
  });

  it('entrena pesos que imitan al experto y se pueden usar en la búsqueda', () => {
    const estado = desdeFen(POSICION_PEON);
    const pesosExperto = { bonoAvancePeon: [0, 4, 100, 0, 0, 0, 0] };

    const ejemplos = generarEjemplosImitacion([estado], {
      profundidadExperta: 1,
      maxAlternativas: 20,
      semilla: 3,
      opcionesIA: { ...OPCIONES_RAPIDAS, pesos: pesosExperto },
    });
    expect(ejemplos).toHaveLength(1);
    expect(uci(ejemplos[0].jugadaExperta)).toBe('e2e3');

    // Con los pesos por defecto el experto (e3) pierde frente a e4.
    const precisionInicial = precisionImitacion(ejemplos, PESOS_POR_DEFECTO);
    expect(precisionInicial).toBeLessThan(1);

    const resultado = entrenarPesosImitacion(ejemplos, {
      epocas: 30,
      tasaAprendizaje: 5,
      semilla: 7,
      pesosIniciales: PESOS_POR_DEFECTO,
    });

    expect(resultado.vector).toHaveLength(NUM_DIMENSIONES_EVALUACION);
    expect(resultado.pares).toBe(ejemplos[0].caracteristicasAlternativas.length);
    expect(resultado.historial).toHaveLength(30);
    expect(resultado.precisionFinal).toBeGreaterThan(resultado.precisionInicial);
    expect(resultado.precisionFinal).toBe(1);
    expect(resultado.perdidaFinal).toBeLessThanOrEqual(resultado.perdidaInicial);

    const recargados = pesosDesdeJSON(pesosAJSON(resultado.pesos));
    expect(recargados).toEqual(resultado.pesos);
    expect(precisionImitacion(ejemplos, recargados)).toBe(1);

    const jugadas = calcularSerieIA(estado, 1, {
      ...OPCIONES_RAPIDAS,
      pesos: recargados,
    });
    expect(jugadas).toHaveLength(1);
    expect(uci(jugadas[0].jugada)).toBe('e2e3');
  });
});
