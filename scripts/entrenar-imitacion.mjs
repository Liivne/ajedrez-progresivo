/**
 * Entrena pesos de evaluación por imitación de la IA actual.
 *
 * Modo corto (una pasada):
 *   npm run entrenar-imitacion -- --max-ejemplos 30 --salida pesos-imitacion.json
 *
 * Modo por tiempo (genera datos y entrena repetidamente hasta cumplir):
 *   npm run entrenar-imitacion -- --minutos 60 --salida pesos-imitacion.json
 *
 * Carga los módulos TypeScript con la API SSR de Vite (ya es dependencia de
 * desarrollo del proyecto) para no añadir un runtime extra.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const raiz = fileURLToPath(new URL('..', import.meta.url));

function opcion(nombre, defecto) {
  const i = process.argv.indexOf(`--${nombre}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) {
    return process.argv[i + 1];
  }
  return defecto;
}

function numero(nombre, defecto) {
  const valor = Number(opcion(nombre, String(defecto)));
  return Number.isFinite(valor) ? valor : defecto;
}

const minutosRaw = opcion('minutos', null);
const segundosRaw = opcion('duracion-segundos', null);
const duracionSegundos =
  segundosRaw !== null
    ? Math.max(0, Number(segundosRaw) || 0)
    : minutosRaw !== null
      ? Math.max(0, (Number(minutosRaw) || 0) * 60)
      : 0;
const modoLargo = duracionSegundos > 0;

const partidas = Math.max(1, Math.floor(numero('partidas', 1)));
const maxSeries = Math.max(1, Math.floor(numero('max-series', 4)));
const maxEjemplosRaw = opcion('max-ejemplos', null);
const maxEjemplos = Math.max(
  1,
  Math.floor(Number(maxEjemplosRaw ?? (modoLargo ? 12_000 : 30)) || 1),
);
const profundidad = Math.max(1, Math.floor(numero('profundidad', 1)));
const limiteMs = Math.max(1, Math.floor(numero('limite-ms', 150)));
const ancho = Math.max(2, Math.floor(numero('ancho', 6)));
const maxAlternativas = Math.max(1, Math.floor(numero('max-alternativas', 6)));
const exploracion = Math.min(1, Math.max(0, numero('exploracion', 0.25)));
const semilla = Math.floor(numero('semilla', 1));
const epocas = Math.max(1, Math.floor(numero('epocas', 20)));
const tasa = Math.max(0, numero('tasa', 5));
const salida = opcion('salida', 'pesos-imitacion.json');

// Opciones del modo por tiempo.
const bloqueEjemplos = Math.max(1, Math.floor(numero('bloque-ejemplos', 6)));
const validacionEjemplos = Math.max(0, Math.floor(numero('validacion-ejemplos', 30)));
const checkpointSegundos = Math.max(5, Math.floor(numero('checkpoint-segundos', 60)));
const logSegundos = Math.max(5, Math.floor(numero('log-segundos', 30)));
const epocasRonda = Math.max(1, Math.floor(numero('epocas-por-ronda', 1)));
const entrada = opcion('entrada', null);

const opcionesIAExperto = {
  limiteMs,
  ancho,
  buscarMates: false,
  prevenirMate: false,
  silenciarLogs: true,
};

function guardarPesos(pesosMod, pesos, ruta) {
  mkdirSync(dirname(ruta), { recursive: true });
  writeFileSync(ruta, `${pesosMod.pesosAJSON(pesos)}\n`, 'utf8');
}

const server = await createServer({
  root: raiz,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false },
});

try {
  const imitacion = await server.ssrLoadModule('/src/imitacion.ts');
  const pesosMod = await server.ssrLoadModule('/src/pesos.ts');

  if (!modoLargo) {
    console.log(
      `Generando hasta ${maxEjemplos} ejemplos por autojuego ` +
        `(semilla ${semilla}, profundidad ${profundidad}, ${limiteMs} ms)...`,
    );
    const ejemplos = imitacion.generarEjemplosAutojuego({
      partidas,
      maxSeries,
      maxEjemplos,
      exploracion,
      semilla,
      profundidadExperta: profundidad,
      maxAlternativas,
      opcionesIA: opcionesIAExperto,
    });

    if (ejemplos.length === 0) {
      throw new Error('No se generó ningún ejemplo de imitación');
    }

    const resultado = imitacion.entrenarPesosImitacion(ejemplos, {
      epocas,
      tasaAprendizaje: tasa,
      semilla,
    });

    guardarPesos(pesosMod, resultado.pesos, salida);

    const porcentaje = valor => `${(valor * 100).toFixed(1)}%`;
    console.log(`Ejemplos: ${resultado.ejemplos} (${resultado.pares} pares)`);
    console.log(
      `Precisión: ${porcentaje(resultado.precisionInicial)} -> ${porcentaje(resultado.precisionFinal)}`,
    );
    console.log(
      `Pérdida: ${resultado.perdidaInicial.toFixed(4)} -> ${resultado.perdidaFinal.toFixed(4)}`,
    );
    console.log(`Pesos guardados en ${salida}`);
  } else {
    const inicio = Date.now();
    const deadline = inicio + duracionSegundos * 1000;
    const restante = () => Math.max(0, deadline - Date.now());
    const segundos = () => `${((Date.now() - inicio) / 1000).toFixed(0)}s`;

    let pesosActuales = entrada
      ? pesosMod.pesosDesdeJSON(readFileSync(entrada, 'utf8'))
      : pesosMod.combinarPesos(pesosMod.PESOS_POR_DEFECTO);

    function generarLote(cantidad, semillaBase, exploracionRollout) {
      const lote = [];
      let semillaUsada = semillaBase;
      let intentosVacios = 0;

      while (
        lote.length < cantidad &&
        restante() > 1_500 &&
        intentosVacios < 5
      ) {
        const faltan = cantidad - lote.length;
        const nuevos = imitacion.generarEjemplosAutojuego({
          partidas: 2,
          maxSeries,
          maxEjemplos: faltan,
          exploracion: exploracionRollout,
          semilla: semillaUsada++,
          profundidadExperta: profundidad,
          maxAlternativas,
          opcionesIA: opcionesIAExperto,
        });
        if (nuevos.length === 0) {
          intentosVacios++;
          continue;
        }
        intentosVacios = 0;
        lote.push(...nuevos);
      }
      return lote;
    }

    function metricasValidacion(pesos) {
      if (validacion.length === 0) return undefined;
      return {
        precision: imitacion.precisionImitacion(validacion, pesos),
        perdida: imitacion.perdidaImitacion(validacion, pesos),
      };
    }

    console.log(
      `Entrenamiento por imitación durante ${(duracionSegundos / 60).toFixed(1)} min ` +
        `(profundidad ${profundidad}, ${limiteMs} ms, ancho ${ancho}, ` +
        `max-series ${maxSeries}, semilla ${semilla})`,
    );
    console.log(
      `Bloque ${bloqueEjemplos} ejemplos, hasta ${maxEjemplos} de entrenamiento, ` +
        `${validacionEjemplos} de validación, ${epocasRonda} época(s)/ronda, ` +
        `checkpoint cada ${checkpointSegundos}s`,
    );

    const validacion = [];
    if (validacionEjemplos > 0) {
      console.log(`Generando ${validacionEjemplos} ejemplos de validación...`);
      let semillaValidacion = semilla + 900_001;
      let vueltas = 0;
      while (
        validacion.length < validacionEjemplos &&
        restante() > 2_000 &&
        vueltas < 20
      ) {
        const faltan = validacionEjemplos - validacion.length;
        const lote = generarLote(faltan, semillaValidacion, 0.5);
        if (lote.length === 0) break;
        validacion.push(...lote);
        semillaValidacion += 1009;
        vueltas++;
      }
      console.log(
        `Validación lista: ${validacion.length} ejemplos (${segundos()} transcurridos)`,
      );
    }

    let mejorMetricas = metricasValidacion(pesosActuales);
    let mejorPesos = pesosActuales;
    let mejorRonda = 0;
    let mejorResumen = '';
    if (mejorMetricas) {
      mejorResumen =
        `val precisión ${(mejorMetricas.precision * 100).toFixed(1)}%, ` +
        `pérdida ${mejorMetricas.perdida.toFixed(4)}`;
      console.log(`Línea base: ${mejorResumen}`);
    }
    guardarPesos(pesosMod, mejorPesos, salida);

    const ejemplos = [];
    let ronda = 0;
    let totalEjemplos = 0;
    let ultimoLog = 0;
    let ultimoCheckpoint = Date.now();
    let ultimoGuardado = Date.now();
    let fallosSeguidos = 0;
    let ultimoResultado;
    let ultimasMetricas = mejorMetricas;

    while (restante() > 1_000) {
      ronda++;

      if (totalEjemplos < maxEjemplos) {
        const cantidad = Math.min(bloqueEjemplos, maxEjemplos - totalEjemplos);
        const lote = generarLote(cantidad, semilla + ronda * 7919, exploracion);
        if (lote.length > 0) {
          ejemplos.push(...lote);
          totalEjemplos += lote.length;
          fallosSeguidos = 0;
        } else if (restante() > 2_000) {
          fallosSeguidos++;
          if (fallosSeguidos >= 5) {
            console.error('No se pudieron generar más ejemplos; se detiene la generación.');
            break;
          }
        } else {
          // Queda muy poco tiempo: seguimos entrenando con lo acumulado.
          fallosSeguidos = 0;
        }
      }

      if (ejemplos.length === 0) continue;

      const resultado = imitacion.entrenarPesosImitacion(ejemplos, {
        epocas: epocasRonda,
        tasaAprendizaje: tasa,
        semilla: semilla + ronda,
        pesosIniciales: pesosActuales,
        escalarAlFinal: true,
      });
      pesosActuales = resultado.pesos;
      ultimoResultado = resultado;

      const metricas = metricasValidacion(pesosActuales);
      ultimasMetricas = metricas ?? {
        precision: resultado.precisionFinal,
        perdida: resultado.perdidaFinal,
      };

      const mejora =
        !mejorMetricas ||
        ultimasMetricas.precision > mejorMetricas.precision ||
        (ultimasMetricas.precision === mejorMetricas.precision &&
          ultimasMetricas.perdida < mejorMetricas.perdida - 1e-12);
      if (mejora) {
        mejorPesos = pesosActuales;
        mejorMetricas = ultimasMetricas;
        mejorRonda = ronda;
        mejorResumen =
          `val precisión ${(ultimasMetricas.precision * 100).toFixed(1)}%, ` +
          `pérdida ${ultimasMetricas.perdida.toFixed(4)}`;
        if (Date.now() - ultimoGuardado >= 10_000) {
          guardarPesos(pesosMod, mejorPesos, salida);
          ultimoGuardado = Date.now();
        }
      }

      if (Date.now() - ultimoLog >= logSegundos * 1000) {
        const pct = ultimasMetricas.precision * 100;
        const pctTrain = resultado.precisionFinal * 100;
        console.log(
          `[${segundos()}] ronda ${ronda} · ejemplos ${totalEjemplos}/${maxEjemplos} · ` +
            `val ${pct.toFixed(1)}% (pérdida ${ultimasMetricas.perdida.toFixed(4)}) · ` +
            `train ${pctTrain.toFixed(1)}% (pérdida ${resultado.perdidaFinal.toFixed(4)}) · ` +
            `restante ${Math.ceil(restante() / 1000)}s`,
        );
        ultimoLog = Date.now();
      }

      if (Date.now() - ultimoCheckpoint >= checkpointSegundos * 1000) {
        guardarPesos(pesosMod, mejorPesos, salida);
        ultimoGuardado = Date.now();
        ultimoCheckpoint = Date.now();
        console.log(`[${segundos()}] checkpoint guardado en ${salida}: ${mejorResumen}`);
      }

      // Ceder el event loop entre rondas para que se pueda interrumpir limpiamente.
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    guardarPesos(pesosMod, mejorPesos, salida);
    const finalMetricas = metricasValidacion(mejorPesos);
    console.log(
      `Tiempo cumplido (${segundos()}). Mejor ronda: ${mejorRonda} · ` +
        `ejemplos de entrenamiento: ${totalEjemplos} · rondas: ${ronda}`,
    );
    if (finalMetricas) {
      console.log(
        `Validación final: precisión ${(finalMetricas.precision * 100).toFixed(1)}%, ` +
          `pérdida ${finalMetricas.perdida.toFixed(4)}`,
      );
    }
    if (ultimoResultado) {
      console.log(
        `Último entrenamiento: ejemplos ${ultimoResultado.ejemplos}, ` +
          `pares ${ultimoResultado.pares}, precisión train ${(ultimoResultado.precisionFinal * 100).toFixed(1)}%`,
      );
    }
    console.log(`Pesos guardados en ${salida}`);
  }
} finally {
  await server.close();
}
