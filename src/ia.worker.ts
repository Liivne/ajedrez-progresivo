/**
 * Worker de la IA: calcula la serie completa sin bloquear la interfaz y
 * transmite cada jugada en cuanto está lista.
 */
import type { Color, NormalMove } from 'chessops/types';
import type { EstadisticasIA, OpcionesIA } from './ia';
import { calcularSerieIA } from './ia';
import { desdeFen } from './progresivo';

export interface SolicitudSerieIA {
  tipo: 'serie';
  id: number;
  fen: string;
  colorIA: Color;
  profundidad: number;
  opciones: OpcionesIA;
}

export type MensajeWorkerIA =
  | {
      tipo: 'jugada';
      id: number;
      fenAntes: string;
      jugada: NormalMove;
      stats: EstadisticasIA;
    }
  | { tipo: 'fin'; id: number }
  | { tipo: 'error'; id: number; mensaje: string };

interface ContextoWorker {
  onmessage: ((ev: MessageEvent<SolicitudSerieIA>) => void) | null;
  postMessage: (msg: MensajeWorkerIA) => void;
}

const ctx = self as unknown as ContextoWorker;

ctx.onmessage = (ev: MessageEvent<SolicitudSerieIA>) => {
  const solicitud = ev.data;
  if (solicitud.tipo !== 'serie') return;

  try {
    const estado = desdeFen(solicitud.fen);
    calcularSerieIA(estado, solicitud.profundidad, solicitud.opciones, item => {
      ctx.postMessage({
        tipo: 'jugada',
        id: solicitud.id,
        fenAntes: item.fenAntes,
        jugada: item.jugada,
        stats: item.stats,
      });
    });
    ctx.postMessage({ tipo: 'fin', id: solicitud.id });
  } catch (err) {
    ctx.postMessage({ tipo: 'error', id: solicitud.id, mensaje: (err as Error).message });
  }
};
