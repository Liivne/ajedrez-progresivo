/**
 * Pesos de la evaluación posicional y su representación vectorial plana.
 *
 * La evaluación es lineal en estas dimensiones. `caracteristicasEvaluacion`
 * devuelve el vector de características de una posición para un color y
 * `evaluar` (en `ia.ts`) calcula exactamente el producto escalar con
 * `pesosAVector(new PesosEvaluacion)`, salvo en posiciones terminales. Esto
 * permite ajustar los pesos a mano, cargarlos desde JSON o entrenarlos por
 * imitación sin duplicar la lógica de evaluación.
 */
import type { Color, Role, Square } from 'chessops/types';
import type { Estado } from './progresivo';

export interface PesosEvaluacion {
  /** Valor de cada pieza (el rey se excluye de la suma material). */
  valorPieza: Record<Role, number>;
  /** Bono por avance de peón según su fila relativa (0 = inicial, 6 = penúltima). */
  bonoAvancePeon: number[];
  /** Pequeño bono por mantener la pareja de alfiles. */
  bonoParejaAlfiles: number;
  /** Penalización por pieza menor aún en la fila inicial. */
  penalizacionDesarrollo: number;
  /** Bono por peón central adelantado (archivo d/e). */
  bonoPeonCentral: number;
  /** Bono por escudo de peones junto al rey. */
  bonoEscudoRey: number;
  /** Penalización por rey adelantado fuera de su fila inicial. */
  penalizacionReyExpuesto: number;
  /**
   * Bono por dejar al rival en jaque al inicio de su serie. Antes valía 150,
   * pero en progresivo dar jaque corta la propia serie: conviene que sea menor
   * que una captura de peón para no premiar jaques prematuros.
   */
  bonoJaque: number;
}

/** Versión parcial de los pesos para opciones, JSON y ajustes puntuales. */
export type PesosEvaluacionParcial = Partial<Omit<PesosEvaluacion, 'valorPieza'>> & {
  valorPieza?: Partial<Record<Role, number>>;
};

export const PESOS_POR_DEFECTO: PesosEvaluacion = {
  valorPieza: {
    pawn: 100,
    knight: 320,
    bishop: 330,
    rook: 500,
    queen: 900,
    king: 20_000,
  },
  bonoAvancePeon: [0, 4, 12, 26, 48, 82, 140],
  bonoParejaAlfiles: 20,
  penalizacionDesarrollo: 8,
  bonoPeonCentral: 8,
  bonoEscudoRey: 10,
  penalizacionReyExpuesto: 12,
  bonoJaque: 40,
};

/** Roles que entran en la suma de material (el rey no cuenta). */
export const ROLES_MATERIAL = ['pawn', 'knight', 'bishop', 'rook', 'queen'] as const;
export type RolMaterial = (typeof ROLES_MATERIAL)[number];

export const FILAS_AVANCE_PEON = 7;

/**
 * Nombres de las 18 dimensiones del vector de pesos, en el mismo orden que
 * usan `pesosAVector`, `vectorAPesos` y `caracteristicasEvaluacion`.
 */
export const DIMENSIONES_EVALUACION = [
  ...ROLES_MATERIAL.map(rol => `valorPieza.${rol}`),
  ...Array.from({ length: FILAS_AVANCE_PEON }, (_, fila) => `bonoAvancePeon.${fila}`),
  'bonoParejaAlfiles',
  'penalizacionDesarrollo',
  'bonoPeonCentral',
  'bonoEscudoRey',
  'penalizacionReyExpuesto',
  'bonoJaque',
] as const;

export const NUM_DIMENSIONES_EVALUACION = DIMENSIONES_EVALUACION.length;

const IDX_AVANCE = ROLES_MATERIAL.length;
const IDX_PAREJA_ALFILES = IDX_AVANCE + FILAS_AVANCE_PEON;
const IDX_DESARROLLO = IDX_PAREJA_ALFILES + 1;
const IDX_PEON_CENTRAL = IDX_DESARROLLO + 1;
const IDX_ESCUDO_REY = IDX_PEON_CENTRAL + 1;
const IDX_REY_EXPUESTO = IDX_ESCUDO_REY + 1;
const IDX_JAQUE = IDX_REY_EXPUESTO + 1;

/** Completa un conjunto parcial de pesos con los valores por defecto. */
export function combinarPesos(parcial: PesosEvaluacionParcial = {}): PesosEvaluacion {
  const base = PESOS_POR_DEFECTO;
  const avance = parcial.bonoAvancePeon ?? base.bonoAvancePeon;

  return {
    valorPieza: { ...base.valorPieza, ...(parcial.valorPieza ?? {}) },
    bonoAvancePeon: Array.from(
      { length: FILAS_AVANCE_PEON },
      (_, fila) => avance[fila] ?? base.bonoAvancePeon[fila],
    ),
    bonoParejaAlfiles: parcial.bonoParejaAlfiles ?? base.bonoParejaAlfiles,
    penalizacionDesarrollo: parcial.penalizacionDesarrollo ?? base.penalizacionDesarrollo,
    bonoPeonCentral: parcial.bonoPeonCentral ?? base.bonoPeonCentral,
    bonoEscudoRey: parcial.bonoEscudoRey ?? base.bonoEscudoRey,
    penalizacionReyExpuesto: parcial.penalizacionReyExpuesto ?? base.penalizacionReyExpuesto,
    bonoJaque: parcial.bonoJaque ?? base.bonoJaque,
  };
}

/** Convierte los pesos con nombre a su vector plano de 18 dimensiones. */
export function pesosAVector(pesos: PesosEvaluacion): number[] {
  const vector: number[] = [];
  for (const rol of ROLES_MATERIAL) vector.push(pesos.valorPieza[rol]);
  for (let fila = 0; fila < FILAS_AVANCE_PEON; fila++) {
    vector.push(pesos.bonoAvancePeon[fila] ?? 0);
  }
  vector.push(
    pesos.bonoParejaAlfiles,
    pesos.penalizacionDesarrollo,
    pesos.bonoPeonCentral,
    pesos.bonoEscudoRey,
    pesos.penalizacionReyExpuesto,
    pesos.bonoJaque,
  );
  return vector;
}

/** Reconstruye los pesos con nombre a partir de un vector plano. */
export function vectorAPesos(
  vector: readonly number[],
  base: PesosEvaluacionParcial = PESOS_POR_DEFECTO,
): PesosEvaluacion {
  const pesos = combinarPesos(base);
  let i = 0;

  for (const rol of ROLES_MATERIAL) {
    const valor = vector[i++];
    if (typeof valor === 'number' && Number.isFinite(valor)) pesos.valorPieza[rol] = valor;
  }
  for (let fila = 0; fila < FILAS_AVANCE_PEON; fila++) {
    const valor = vector[i++];
    if (typeof valor === 'number' && Number.isFinite(valor)) pesos.bonoAvancePeon[fila] = valor;
  }

  const escalares = [
    'bonoParejaAlfiles',
    'penalizacionDesarrollo',
    'bonoPeonCentral',
    'bonoEscudoRey',
    'penalizacionReyExpuesto',
    'bonoJaque',
  ] as const;
  for (const campo of escalares) {
    const valor = vector[i++];
    if (typeof valor === 'number' && Number.isFinite(valor)) pesos[campo] = valor;
  }

  return pesos;
}

function numeroFinito(valor: unknown, nombre: string): number {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) {
    throw new Error(`Peso inválido para ${nombre}: se esperaba un número finito`);
  }
  return valor;
}

/** Serializa los pesos a JSON legible. */
export function pesosAJSON(pesos: PesosEvaluacion, espacio = 2): string {
  return JSON.stringify(combinarPesos(pesos), null, espacio);
}

/**
 * Carga pesos desde JSON (completo o parcial). Los campos ausentes toman el
 * valor por defecto; los campos presentes deben ser números finitos.
 */
export function pesosDesdeJSON(texto: string): PesosEvaluacion {
  let datos: unknown;
  try {
    datos = JSON.parse(texto);
  } catch {
    throw new Error('JSON de pesos inválido');
  }
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) {
    throw new Error('Los pesos deben ser un objeto JSON');
  }

  const obj = datos as Record<string, unknown>;
  const parcial: PesosEvaluacionParcial = {};

  if (obj.valorPieza !== undefined) {
    if (!obj.valorPieza || typeof obj.valorPieza !== 'object' || Array.isArray(obj.valorPieza)) {
      throw new Error('valorPieza debe ser un objeto');
    }
    const entrada = obj.valorPieza as Record<string, unknown>;
    const valores = { ...PESOS_POR_DEFECTO.valorPieza };
    for (const rol of ROLES_MATERIAL) {
      if (entrada[rol] !== undefined) valores[rol] = numeroFinito(entrada[rol], `valorPieza.${rol}`);
    }
    if (entrada.king !== undefined) valores.king = numeroFinito(entrada.king, 'valorPieza.king');
    parcial.valorPieza = valores;
  }

  if (obj.bonoAvancePeon !== undefined) {
    if (!Array.isArray(obj.bonoAvancePeon)) {
      throw new Error('bonoAvancePeon debe ser un arreglo de números');
    }
    const avance = [...PESOS_POR_DEFECTO.bonoAvancePeon];
    for (let fila = 0; fila < Math.min(FILAS_AVANCE_PEON, obj.bonoAvancePeon.length); fila++) {
      avance[fila] = numeroFinito(obj.bonoAvancePeon[fila], `bonoAvancePeon.${fila}`);
    }
    parcial.bonoAvancePeon = avance;
  }

  const escalares = [
    'bonoParejaAlfiles',
    'penalizacionDesarrollo',
    'bonoPeonCentral',
    'bonoEscudoRey',
    'penalizacionReyExpuesto',
    'bonoJaque',
  ] as const;
  for (const campo of escalares) {
    if (obj[campo] !== undefined) parcial[campo] = numeroFinito(obj[campo], campo);
  }

  return combinarPesos(parcial);
}

/** Fila relativa del color: 0 es su fila inicial y 7 la última. */
export function filaRelativa(color: Color, sq: Square): number {
  const fila = sq >> 3;
  return color === 'white' ? fila : 7 - fila;
}

/**
 * Unidades de escudo de peones alrededor del rey: 1 por peón en la fila
 * inmediata y 0.5 por peón en la segunda fila.
 */
export function unidadesEscudoRey(e: Estado, color: Color): number {
  const rey = e.pos.board.kingOf(color);
  if (rey === undefined) return 0;

  const fila = rey >> 3;
  const archivo = rey & 7;
  let unidades = 0;

  for (const avance of [1, 2]) {
    const filaEscudo = fila + (color === 'white' ? avance : -avance);
    if (filaEscudo < 0 || filaEscudo > 7) continue;
    for (let df = -1; df <= 1; df++) {
      const archivoEscudo = archivo + df;
      if (archivoEscudo < 0 || archivoEscudo > 7) continue;
      const pieza = e.pos.board.get(filaEscudo * 8 + archivoEscudo);
      if (pieza?.color === color && pieza.role === 'pawn') {
        unidades += avance === 1 ? 1 : 0.5;
      }
    }
  }

  return unidades;
}

/**
 * Vector de 18 características de una posición no terminal para `colorIA`,
 * en el mismo orden que `DIMENSIONES_EVALUACION`. El producto escalar con
 * `pesosAVector(pesos)` coincide con la evaluación posicional.
 */
export function caracteristicasEvaluacion(e: Estado, colorIA: Color = e.pos.turn): number[] {
  const f = new Array<number>(NUM_DIMENSIONES_EVALUACION).fill(0);
  const rival: Color = colorIA === 'white' ? 'black' : 'white';
  const tablero = e.pos.board;

  let alfilesPropios = 0;
  let alfilesRival = 0;
  let propiosSinDesarrollar = 0;
  let rivalesSinDesarrollar = 0;

  for (const sq of tablero.occupied) {
    const pieza = tablero.get(sq);
    if (!pieza || pieza.role === 'king') continue;

    const propia = pieza.color === colorIA;
    const signo = propia ? 1 : -1;

    const idxMaterial = (ROLES_MATERIAL as readonly Role[]).indexOf(pieza.role);
    if (idxMaterial >= 0) f[idxMaterial] += signo;

    const fila = filaRelativa(pieza.color, sq);

    if (pieza.role === 'pawn') {
      f[IDX_AVANCE + fila] += signo;
      const archivo = sq & 7;
      if ((archivo === 3 || archivo === 4) && fila >= 2) f[IDX_PEON_CENTRAL] += signo;
    } else if (pieza.role === 'bishop' || pieza.role === 'knight') {
      if (pieza.role === 'bishop') {
        if (propia) alfilesPropios++;
        else alfilesRival++;
      }
      if (fila === 0) {
        if (propia) propiosSinDesarrollar++;
        else rivalesSinDesarrollar++;
      }
    }
  }

  f[IDX_PAREJA_ALFILES] = (alfilesPropios >= 2 ? 1 : 0) - (alfilesRival >= 2 ? 1 : 0);
  // El término de desarrollo resta puntos a las piezas propias sin desarrollar
  // y a las rivales sin desarrollar: desde la perspectiva de colorIA el signo
  // positivo es "el rival tiene piezas sin desarrollar".
  f[IDX_DESARROLLO] = rivalesSinDesarrollar - propiosSinDesarrollar;
  f[IDX_ESCUDO_REY] = unidadesEscudoRey(e, colorIA) - unidadesEscudoRey(e, rival);

  const reyPropio = tablero.kingOf(colorIA);
  const reyRival = tablero.kingOf(rival);
  const filaReyPropio = reyPropio === undefined ? 0 : filaRelativa(colorIA, reyPropio);
  const filaReyRival = reyRival === undefined ? 0 : filaRelativa(rival, reyRival);
  // Un rey rival adelantado es bueno para colorIA; uno propio adelantado es malo.
  f[IDX_REY_EXPUESTO] = filaReyRival - filaReyPropio;

  if (e.hechas === 0 && e.pos.isCheck()) {
    f[IDX_JAQUE] = e.pos.turn === colorIA ? -1 : 1;
  }

  return f;
}
