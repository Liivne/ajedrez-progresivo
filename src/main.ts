import { Chessground } from '@lichess-org/chessground';
import type { Api } from '@lichess-org/chessground/api';
import type { Key } from '@lichess-org/chessground/types';
import '@lichess-org/chessground/assets/chessground.base.css';
import '@lichess-org/chessground/assets/chessground.brown.css';
import '@lichess-org/chessground/assets/chessground.cburnett.css';
import './estilo.css';
import type { EstadisticasIA } from './ia';
import type { MensajeWorkerIA, SolicitudSerieIA } from './ia.worker';
import { pesosDesdeJSON, type PesosEvaluacion } from './pesos';

import { makeBoardFen } from 'chessops/fen';
import type { Color, NormalMove, Role } from 'chessops/types';
import { makeSquare, parseSquare } from 'chessops/util';
import {
  aFen,
  desdeFen,
  destinosParaTablero,
  type Estado,
  esPromocion,
  jugar,
  normalizarEnroque,
  nuevaPartida,
} from './progresivo';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const nombreColor = (c: Color) => (c === 'white' ? 'Blancas' : 'Negras');
const MOTIVOS = {
  mate: 'jaque mate',
  ahogado: 'tablas por ahogado',
  'diez-series': 'tablas: diez series sin capturas ni movimientos de peón',
  material: 'tablas: solo quedan los reyes',
} as const;

const LIMITE_IA_MS = 6_000;
const ANCHO_IA = 6;
const PROFUNDIDAD_IA = 2;
const RETRASO_JUGADA_IA_MS = 450;

let pila: Estado[] = [nuevaPartida()];
let orientacion: Color = 'white';
/** Pesos personalizados cargados desde JSON; undefined usa los defaults. */
let pesosIA: PesosEvaluacion | undefined;
const actual = () => pila[pila.length - 1];

type ItemJugadaIA = Extract<MensajeWorkerIA, { tipo: 'jugada' }>;

let workerIA: Worker | undefined;
let idSolicitudIA = 0;
let colaJugadasIA: ItemJugadaIA[] = [];
let temporizadorIA: ReturnType<typeof setTimeout> | undefined;

const cg: Api = Chessground($('tablero'), {
  coordinates: true,
  animation: { duration: 180 },
  highlight: { lastMove: true, check: true },
  movable: { free: false, showDests: true, rookCastle: true, events: { after: alMover } },
  premovable: { enabled: false },
  draggable: { showGhost: true },
});

function alMover(orig: Key, dest: Key) {
  const e = actual();
  const move = normalizarEnroque(e, { from: parseSquare(orig)!, to: parseSquare(dest)! });
  if (esPromocion(e, move)) {
    elegirPromocion(e.pos.turn, dest, role => (role ? aplicar({ ...move, promotion: role }) : dibujar()));
  } else aplicar(move);
}

function aplicar(move: NormalMove, origen: 'humano' | 'ia' = 'humano') {
  if (origen === 'humano') cancelarIA();

  const e = actual();
  const sig = jugar(e, move);
  pila.push(sig);
  if (sig.hechas === 0 && !sig.resultado && $<HTMLInputElement>('auto-girar').checked) orientacion = sig.pos.turn;
  dibujar();

  // Si ahora le toca a las negras (la IA), calcular y reproducir su serie completa.
  if (origen === 'humano' && !sig.resultado && sig.pos.turn === 'black') {
    solicitarSerieIA(sig);
  }
}

function crearWorkerIA(): Worker {
  if (!workerIA) {
    workerIA = new Worker(new URL('./ia.worker.ts', import.meta.url), { type: 'module' });
    workerIA.onmessage = (ev: MessageEvent<MensajeWorkerIA>) => recibirMensajeIA(ev.data);
    workerIA.onerror = ev => {
      const mensaje = ev.message || 'error desconocido';
      cancelarIA();
      const el = $('ia-stats');
      el.textContent = `IA: error (${mensaje})`;
      el.hidden = false;
    };
  }
  return workerIA;
}

function cancelarIA() {
  idSolicitudIA++;
  colaJugadasIA = [];
  if (temporizadorIA !== undefined) {
    clearTimeout(temporizadorIA);
    temporizadorIA = undefined;
  }
  if (workerIA) {
    workerIA.terminate();
    workerIA = undefined;
  }
}

function solicitarSerieIA(e: Estado = actual()) {
  if (e.resultado || e.pos.turn !== 'black') return;

  cancelarIA();
  const id = idSolicitudIA;
  mostrarPensandoIA();
  const worker = crearWorkerIA();
  const solicitud: SolicitudSerieIA = {
    tipo: 'serie',
    id,
    fen: aFen(e),
    colorIA: 'black',
    profundidad: PROFUNDIDAD_IA,
    opciones: pesosIA
      ? { limiteMs: LIMITE_IA_MS, ancho: ANCHO_IA, pesos: pesosIA }
      : { limiteMs: LIMITE_IA_MS, ancho: ANCHO_IA },
  };
  worker.postMessage(solicitud);
}

function recibirMensajeIA(msg: MensajeWorkerIA) {
  if (msg.id !== idSolicitudIA) return;

  if (msg.tipo === 'jugada') {
    colaJugadasIA.push(msg);
    programarReproduccionIA();
    return;
  }

  if (msg.tipo === 'error') {
    cancelarIA();
    const el = $('ia-stats');
    el.textContent = `IA: error (${msg.mensaje})`;
    el.hidden = false;
  }
}

function programarReproduccionIA() {
  if (temporizadorIA !== undefined || colaJugadasIA.length === 0) return;
  temporizadorIA = setTimeout(() => {
    temporizadorIA = undefined;
    reproducirSiguienteIA();
  }, RETRASO_JUGADA_IA_MS);
}

function reproducirSiguienteIA() {
  const item = colaJugadasIA.shift();
  if (!item || item.id !== idSolicitudIA) return;

  if (aFen(actual()) !== item.fenAntes) {
    cancelarIA();
    return;
  }

  try {
    mostrarStatsIA(item.stats);
    aplicar(item.jugada, 'ia');
  } catch (err) {
    console.error('No se pudo aplicar la jugada de la IA', err);
    cancelarIA();
    return;
  }

  if (colaJugadasIA.length > 0) programarReproduccionIA();
}

function mostrarPensandoIA() {
  const el = $('ia-stats');
  el.textContent = 'IA pensando…';
  el.hidden = false;
}

function mostrarStatsIA(s: EstadisticasIA) {
  const el = $('ia-stats');
  if (s.mateAStar) {
    el.textContent =
      `IA: mate en ${s.jugadasHastaMate} jugada(s) (A* · ` +
      `${s.nodosAStar.toLocaleString('es')} nodos · ${s.tiempoMs.toFixed(0)} ms)`;
    el.hidden = false;
    return;
  }
  const partes = [
    `IA: profundidad ${s.profundidadAlcanzada}`,
    `${s.nodosVisitados.toLocaleString('es')} nodos`,
    `${s.tiempoMs.toFixed(0)} ms`,
    `${s.posicionesUnicas.toLocaleString('es')} posiciones únicas`,
  ];
  if (s.abortada) partes.push('límite de tiempo alcanzado');
  if (s.amenazasDeMateEvitadas > 0) {
    partes.push(`${s.amenazasDeMateEvitadas} amenaza(s) de mate evitada(s)`);
  }
  el.textContent = partes.join(' · ');
  el.hidden = false;
}

function ocultarStatsIA() {
  const el = $('ia-stats');
  el.textContent = '';
  el.hidden = true;
}

function dibujar() {
  const e = actual();
  const terminada = !!e.resultado;
  cg.set({
    fen: makeBoardFen(e.pos.board),
    orientation: orientacion,
    turnColor: e.pos.turn,
    // A mitad de serie el que mueve nunca está en jaque; solo puede estarlo al empezarla.
    check: !terminada || e.resultado?.motivo === 'mate' ? e.pos.isCheck() : false,
    lastMove: e.ultima ? [makeSquare(e.ultima.from), makeSquare(e.ultima.to)] : undefined,
    movable: { color: terminada ? undefined : e.pos.turn, dests: destinosParaTablero(e) },
  });
  dibujarEstado(e);
  dibujarJugadas(e);
  $<HTMLInputElement>('fen').value = aFen(e);
  $<HTMLButtonElement>('deshacer').disabled = pila.length === 1;
}

function dibujarEstado(e: Estado) {
  const estado = $('estado');
  if (e.resultado) {
    const r = e.resultado;
    estado.className = 'estado fin';
    estado.textContent = r.ganador
      ? `${MOTIVOS[r.motivo][0].toUpperCase()}${MOTIVOS[r.motivo].slice(1)}. Ganan las ${nombreColor(r.ganador).toLowerCase()}.`
      : `Partida terminada: ${MOTIVOS[r.motivo]}.`;
  } else {
    estado.className = `estado turno-${e.pos.turn}`;
    const jaque = e.hechas === 0 && e.pos.isCheck() ? ' Estás en jaque: esquívalo con esta jugada.' : '';
    estado.textContent = `Juegan ${nombreColor(e.pos.turn).toLowerCase()} · serie ${e.serie} · jugada ${e.hechas + 1} de ${e.serie}.${jaque}`;
  }
  const fichas = $('fichas');
  fichas.replaceChildren();
  if (!e.resultado && e.serie <= 40) {
    for (let i = 0; i < e.serie; i++) {
      const f = document.createElement('span');
      f.className = i < e.hechas ? 'hecha' : i === e.hechas ? 'actual' : '';
      fichas.append(f);
    }
  }
}

function dibujarJugadas(e: Estado) {
  const lista = $('jugadas');
  lista.replaceChildren(
    ...e.historial.map(s => {
      const li = document.createElement('li');
      li.className = `serie-${s.color}`;
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = `${s.numero}.`;
      const sans = document.createElement('span');
      sans.textContent = s.sans.join(' ');
      li.append(num, sans);
      if (s.cortadaPorJaque) {
        const nota = document.createElement('span');
        nota.className = 'nota';
        nota.textContent = `(${s.numero - s.sans.length} perdidas por el jaque)`;
        li.append(nota);
      }
      return li;
    }),
  );
  lista.scrollTop = lista.scrollHeight;
}

function elegirPromocion(color: Color, dest: Key, listo: (role?: Role) => void) {
  const caja = $('promocion');
  const roles: Role[] = ['queen', 'knight', 'rook', 'bishop'];
  caja.replaceChildren(
    ...roles.map(role => {
      const b = document.createElement('button');
      b.title = { queen: 'Dama', knight: 'Caballo', rook: 'Torre', bishop: 'Alfil' }[role as 'queen'];
      const pieza = document.createElement('piece');
      pieza.className = `${role} ${color}`;
      b.append(pieza);
      b.onclick = () => cerrar(role);
      return b;
    }),
  );
  const columna = dest.charCodeAt(0) - 97;
  caja.style.setProperty('--columna', String(orientacion === 'white' ? columna : 7 - columna));
  caja.classList.toggle('abajo', color !== orientacion);
  caja.hidden = false;
  const fuera = (ev: MouseEvent) => {
    if (!caja.contains(ev.target as Node)) cerrar();
  };
  setTimeout(() => document.addEventListener('mousedown', fuera), 0);
  function cerrar(role?: Role) {
    document.removeEventListener('mousedown', fuera);
    caja.hidden = true;
    listo(role);
  }
}

$('nueva').onclick = () => {
  cancelarIA();
  pila = [nuevaPartida()];
  orientacion = 'white';
  ocultarStatsIA();
  dibujar();
};
$('deshacer').onclick = () => {
  cancelarIA();
  if (pila.length > 1) pila.pop();
  ocultarStatsIA();
  dibujar();
};
$('girar').onclick = () => {
  orientacion = orientacion === 'white' ? 'black' : 'white';
  dibujar();
};
$('cargar-fen').onclick = () => {
  const error = $('error-fen');
  try {
    const estado = desdeFen($<HTMLInputElement>('fen').value);
    cancelarIA();
    pila = [estado];
    ocultarStatsIA();
    error.hidden = true;
    dibujar();
    if (!estado.resultado && estado.pos.turn === 'black') solicitarSerieIA(estado);
  } catch (err) {
    error.textContent = (err as Error).message;
    error.hidden = false;
  }
};
$('copiar-fen').onclick = () => navigator.clipboard?.writeText(aFen(actual()));

$<HTMLInputElement>('pesos-archivo').addEventListener('change', async ev => {
  const input = ev.currentTarget as HTMLInputElement;
  const archivo = input.files?.[0];
  const estado = $('pesos-estado');
  if (!archivo) return;

  try {
    pesosIA = pesosDesdeJSON(await archivo.text());
    estado.textContent = `Pesos personalizados activos: ${archivo.name} (peón ${pesosIA.valorPieza.pawn}, dama ${pesosIA.valorPieza.queen}, jaque ${pesosIA.bonoJaque})`;
    estado.classList.remove('error');
  } catch (err) {
    pesosIA = undefined;
    input.value = '';
    estado.textContent = `No se pudo cargar: ${(err as Error).message}`;
    estado.classList.add('error');
  }
});

$('pesos-defecto').onclick = () => {
  pesosIA = undefined;
  $<HTMLInputElement>('pesos-archivo').value = '';
  const estado = $('pesos-estado');
  estado.textContent = 'Pesos por defecto';
  estado.classList.remove('error');
};

dibujar();
