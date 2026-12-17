/**
 * Aprendizaje por imitación sobre la evaluación lineal de la IA.
 *
 * El flujo es:
 * 1. `generarEjemplosImitacion` / `generarEjemplosAutojuego` consultan a la IA
 *    experta y guardan, para cada posición, las características de la posición
 *    resultante de la jugada experta y de varias alternativas legales.
 * 2. `entrenarPesosImitacion` ajusta los pesos para que la jugada experta
 *    puntúe por encima de las alternativas (ranking pairwise con regresión
 *    logística y SGD).
 * 3. Los pesos resultantes (`PesosEvaluacion`) se pueden usar en
 *    `OpcionesIA.pesos`, exportar con `pesosAJSON` y volver a cargar con
 *    `pesosDesdeJSON`.
 */
import type { NormalMove } from 'chessops/types';
import {
  elegirMejorJugada,
  generarMovimientosLegales,
  type OpcionesIA,
} from './ia';
import {
  caracteristicasEvaluacion,
  combinarPesos,
  NUM_DIMENSIONES_EVALUACION,
  PESOS_POR_DEFECTO,
  pesosAVector,
  vectorAPesos,
  type PesosEvaluacion,
  type PesosEvaluacionParcial,
} from './pesos';
import { aFen, type Estado, jugar, nuevaPartida } from './progresivo';

export interface EjemploImitacion {
  /** FEN progresivo de la posición de decisión. */
  fen: string;
  /** Jugada elegida por el experto en esa posición. */
  jugadaExperta: NormalMove;
  /** Vector de características de la posición tras la jugada experta. */
  caracteristicasExperta: number[];
  /** Vectores de características de posiciones tras alternativas legales. */
  caracteristicasAlternativas: number[][];
}

export interface OpcionesEjemplosImitacion {
  /** Profundidad en series del experto (por defecto 1). */
  profundidadExperta?: number;
  /**
   * Opciones pasadas al experto. Por defecto: 150 ms, ancho 6, sin A* de mate
   * ni fase de prevención de mate, para generar datos rápido. Se puede
   * sobrescribir cualquier campo, incluidos `pesos`, `limiteMs`, etc.
   */
  opcionesIA?: OpcionesIA;
  /** Máximo de alternativas por ejemplo (por defecto 6). */
  maxAlternativas?: number;
  /** Semilla del generador aleatorio para muestrear alternativas (por defecto 1). */
  semilla?: number;
}

export interface OpcionesAutojuegoImitacion extends OpcionesEjemplosImitacion {
  /** Número de partidas de autojuego (por defecto 1). */
  partidas?: number;
  /** Máximo de series a jugar por partida (por defecto 6). */
  maxSeries?: number;
  /** Máximo total de ejemplos a generar (por defecto 40). */
  maxEjemplos?: number;
  /**
   * Probabilidad de que el rollout elija una jugada legal aleatoria en lugar
   * de la del experto, para diversificar posiciones (por defecto 0.25).
   * Las etiquetas de los ejemplos siempre son las del experto.
   */
  exploracion?: number;
}

interface OpcionesNormalizadas {
  profundidad: number;
  opcionesIA: OpcionesIA;
  maxAlternativas: number;
}

function normalizarOpciones(opciones: OpcionesEjemplosImitacion): OpcionesNormalizadas {
  return {
    profundidad: Math.max(1, Math.floor(opciones.profundidadExperta ?? 1)),
    opcionesIA: {
      limiteMs: 150,
      ancho: 6,
      buscarMates: false,
      prevenirMate: false,
      silenciarLogs: true,
      ...opciones.opcionesIA,
    },
    maxAlternativas: Math.max(1, Math.floor(opciones.maxAlternativas ?? 6)),
  };
}

function mismaJugada(a: NormalMove, b: NormalMove): boolean {
  return a.from === b.from && a.to === b.to && a.promotion === b.promotion;
}

/** Generador PRNG determinista (mulberry32) para datos reproducibles. */
export function crearGeneradorAleatorio(semilla = 1): () => number {
  let estado = semilla >>> 0;
  return () => {
    estado = (estado + 0x6d2b79f5) >>> 0;
    let t = estado;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface DecisionExperta {
  jugada: NormalMove;
  ejemplo?: EjemploImitacion;
}

function analizarDecision(
  e: Estado,
  opciones: OpcionesNormalizadas,
  aleatorio: () => number,
): DecisionExperta | undefined {
  if (e.resultado) return undefined;

  const { jugada } = elegirMejorJugada(e, opciones.profundidad, true, opciones.opcionesIA);
  if (!jugada) return undefined;

  const colorMover = e.pos.turn;
  const sigExperta = jugar(e, jugada, false);
  // Las posiciones de mate/tablas no se representan bien con la evaluación
  // posicional; se usan para el rollout pero no como ejemplo de ranking.
  if (sigExperta.resultado) return { jugada };

  const alternativas = generarMovimientosLegales(e).filter(m => !mismaJugada(m, jugada));
  // Barajado determinista para muestrear alternativas variadas si hay muchas.
  for (let i = alternativas.length - 1; i > 0; i--) {
    const j = Math.floor(aleatorio() * (i + 1));
    [alternativas[i], alternativas[j]] = [alternativas[j], alternativas[i]];
  }

  const caracteristicasAlternativas: number[][] = [];
  for (const alt of alternativas) {
    if (caracteristicasAlternativas.length >= opciones.maxAlternativas) break;
    const sigAlt = jugar(e, alt, false);
    if (sigAlt.resultado) continue;
    caracteristicasAlternativas.push(caracteristicasEvaluacion(sigAlt, colorMover));
  }

  if (caracteristicasAlternativas.length === 0) return { jugada };

  return {
    jugada,
    ejemplo: {
      fen: aFen(e),
      jugadaExperta: jugada,
      caracteristicasExperta: caracteristicasEvaluacion(sigExperta, colorMover),
      caracteristicasAlternativas,
    },
  };
}

/**
 * Genera ejemplos de imitación a partir de una lista de posiciones dadas.
 * Para cada posición consulta al experto y guarda su jugada frente a
 * alternativas legales. El resultado es determinista para una misma semilla.
 */
export function generarEjemplosImitacion(
  estados: readonly Estado[],
  opciones: OpcionesEjemplosImitacion = {},
): EjemploImitacion[] {
  const normalizadas = normalizarOpciones(opciones);
  const aleatorio = crearGeneradorAleatorio(opciones.semilla ?? 1);
  const ejemplos: EjemploImitacion[] = [];

  for (const estado of estados) {
    const decision = analizarDecision(estado, normalizadas, aleatorio);
    if (decision?.ejemplo) ejemplos.push(decision.ejemplo);
  }

  return ejemplos;
}

/**
 * Genera un dataset de imitación mediante autojuego con el experto.
 * El rollout puede explorar jugadas aleatorias, pero las etiquetas siempre
 * son las jugadas que elegiría el experto en la posición correspondiente.
 */
export function generarEjemplosAutojuego(
  opciones: OpcionesAutojuegoImitacion = {},
): EjemploImitacion[] {
  const normalizadas = normalizarOpciones(opciones);
  const aleatorio = crearGeneradorAleatorio(opciones.semilla ?? 1);
  const partidas = Math.max(1, Math.floor(opciones.partidas ?? 1));
  const maxSeries = Math.max(1, Math.floor(opciones.maxSeries ?? 6));
  const maxEjemplos = Math.max(0, Math.floor(opciones.maxEjemplos ?? 40));
  const exploracion = Math.min(1, Math.max(0, opciones.exploracion ?? 0.25));
  const ejemplos: EjemploImitacion[] = [];

  for (let partida = 0; partida < partidas && ejemplos.length < maxEjemplos; partida++) {
    let estado = nuevaPartida();

    while (!estado.resultado && estado.serie <= maxSeries && ejemplos.length < maxEjemplos) {
      const decision = analizarDecision(estado, normalizadas, aleatorio);
      if (!decision) break;
      if (decision.ejemplo) ejemplos.push(decision.ejemplo);
      if (ejemplos.length >= maxEjemplos) break;

      const legales = generarMovimientosLegales(estado);
      if (legales.length === 0) break;

      const elegida =
        aleatorio() < exploracion
          ? legales[Math.floor(aleatorio() * legales.length)]
          : decision.jugada;
      estado = jugar(estado, elegida, false);
    }
  }

  return ejemplos;
}

function productoEscalar(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  let suma = 0;
  for (let i = 0; i < n; i++) suma += a[i] * b[i];
  return suma;
}

function sigmoide(x: number): number {
  if (x >= 0) {
    const exp = Math.exp(-x);
    return 1 / (1 + exp);
  }
  const exp = Math.exp(x);
  return exp / (1 + exp);
}

function softplus(x: number): number {
  if (x > 50) return x;
  if (x < -50) return Math.exp(x);
  return Math.log1p(Math.exp(x));
}

function precisionConVector(
  ejemplos: readonly EjemploImitacion[],
  vector: readonly number[],
): number {
  if (ejemplos.length === 0) return 0;
  let aciertos = 0;

  for (const ejemplo of ejemplos) {
    const puntajeExperto = productoEscalar(vector, ejemplo.caracteristicasExperta);
    let mejorAlternativa = -Infinity;
    for (const alternativa of ejemplo.caracteristicasAlternativas) {
      const puntaje = productoEscalar(vector, alternativa);
      if (puntaje > mejorAlternativa) mejorAlternativa = puntaje;
    }
    if (puntajeExperto > mejorAlternativa) aciertos++;
  }

  return aciertos / ejemplos.length;
}

function perdidaConVector(
  ejemplos: readonly EjemploImitacion[],
  vector: readonly number[],
): number {
  let suma = 0;
  let pares = 0;

  for (const ejemplo of ejemplos) {
    const puntajeExperto = productoEscalar(vector, ejemplo.caracteristicasExperta);
    for (const alternativa of ejemplo.caracteristicasAlternativas) {
      const z = puntajeExperto - productoEscalar(vector, alternativa);
      suma += softplus(-z);
      pares++;
    }
  }

  return pares === 0 ? 0 : suma / pares;
}

/** Porcentaje de ejemplos donde la jugada experta supera a todas las alternativas. */
export function precisionImitacion(
  ejemplos: readonly EjemploImitacion[],
  pesos: PesosEvaluacionParcial = PESOS_POR_DEFECTO,
): number {
  return precisionConVector(ejemplos, pesosAVector(combinarPesos(pesos)));
}

/** Pérdida logística pairwise media (útil para seguir el entrenamiento). */
export function perdidaImitacion(
  ejemplos: readonly EjemploImitacion[],
  pesos: PesosEvaluacionParcial = PESOS_POR_DEFECTO,
): number {
  return perdidaConVector(ejemplos, pesosAVector(combinarPesos(pesos)));
}

export interface OpcionesEntrenamientoImitacion {
  /** Pasadas completas sobre el dataset (por defecto 20). */
  epocas?: number;
  /** Tasa de aprendizaje del SGD pairwise (por defecto 5). */
  tasaAprendizaje?: number;
  /** Margen deseado entre el puntaje del experto y cada alternativa (por defecto 0). */
  margen?: number;
  /** Semilla del barajado (por defecto 1). */
  semilla?: number;
  /** Punto de partida del entrenamiento (por defecto pesos por defecto). */
  pesosIniciales?: PesosEvaluacionParcial;
  /**
   * Reescala el vector final para conservar la norma L2 de los pesos iniciales.
   * No cambia el ranking, solo mantiene una magnitud cómoda para la búsqueda.
   */
  escalarAlFinal?: boolean;
}

export interface EpocaEntrenamientoImitacion {
  epoca: number;
  perdida: number;
  precision: number;
}

export interface ResultadoEntrenamientoImitacion {
  pesos: PesosEvaluacion;
  vector: number[];
  ejemplos: number;
  pares: number;
  epocas: number;
  perdidaInicial: number;
  perdidaFinal: number;
  precisionInicial: number;
  precisionFinal: number;
  historial: EpocaEntrenamientoImitacion[];
}

/**
 * Ajusta los pesos para imitar las decisiones del experto mediante ranking
 * pairwise: por cada alternativa se empuja el vector de pesos en la dirección
 * `caracteristicasExperta - caracteristicaAlternativa` cuando el margen no se
 * cumple. El paso se normaliza por la norma al cuadrado de la diferencia para
 * que sea estable con independencia de la escala de las características.
 */
export function entrenarPesosImitacion(
  ejemplos: readonly EjemploImitacion[],
  opciones: OpcionesEntrenamientoImitacion = {},
): ResultadoEntrenamientoImitacion {
  if (ejemplos.length === 0) {
    throw new Error('No hay ejemplos de imitación para entrenar');
  }

  const inicial = combinarPesos(opciones.pesosIniciales ?? PESOS_POR_DEFECTO);
  const vector = pesosAVector(inicial);
  const normaInicial = Math.hypot(...vector);
  const epocas = Math.max(1, Math.floor(opciones.epocas ?? 20));
  const tasa = Math.max(0, opciones.tasaAprendizaje ?? 5);
  const margen = opciones.margen ?? 0;
  const aleatorio = crearGeneradorAleatorio(opciones.semilla ?? 1);
  const indices = ejemplos.map((_, i) => i);
  const historial: EpocaEntrenamientoImitacion[] = [];

  const perdidaInicial = perdidaConVector(ejemplos, vector);
  const precisionInicial = precisionConVector(ejemplos, vector);
  const pares = ejemplos.reduce((total, e) => total + e.caracteristicasAlternativas.length, 0);

  for (let epoca = 1; epoca <= epocas; epoca++) {
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(aleatorio() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }

    for (const idx of indices) {
      const ejemplo = ejemplos[idx];
      const alternativas = ejemplo.caracteristicasAlternativas;
      if (alternativas.length === 0) continue;

      for (const alternativa of alternativas) {
        const diff = new Array<number>(NUM_DIMENSIONES_EVALUACION);
        let norma2 = 0;
        for (let d = 0; d < NUM_DIMENSIONES_EVALUACION; d++) {
          const valor =
            (ejemplo.caracteristicasExperta[d] ?? 0) - (alternativa[d] ?? 0);
          diff[d] = valor;
          norma2 += valor * valor;
        }
        if (norma2 <= 1e-12) continue;

        const z = productoEscalar(vector, diff);
        const factor = sigmoide(margen - z);
        if (factor <= 1e-12) continue;

        const paso = (tasa * factor) / (norma2 * alternativas.length);
        for (let d = 0; d < NUM_DIMENSIONES_EVALUACION; d++) {
          vector[d] += paso * diff[d];
        }
      }
    }

    historial.push({
      epoca,
      perdida: perdidaConVector(ejemplos, vector),
      precision: precisionConVector(ejemplos, vector),
    });
  }

  const escalar = opciones.escalarAlFinal ?? true;
  if (escalar) {
    const normaFinal = Math.hypot(...vector);
    if (normaFinal > 1e-12 && normaInicial > 1e-12) {
      const factor = normaInicial / normaFinal;
      for (let i = 0; i < vector.length; i++) vector[i] *= factor;
    }
  }

  return {
    pesos: vectorAPesos(vector),
    vector: [...vector],
    ejemplos: ejemplos.length,
    pares,
    epocas,
    perdidaInicial,
    perdidaFinal: perdidaConVector(ejemplos, vector),
    precisionInicial,
    precisionFinal: precisionConVector(ejemplos, vector),
    historial,
  };
}
