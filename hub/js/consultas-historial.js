// =========================================================
// consultas-historial.js
// Consultas por página y conteos en el servidor para los historiales de
// Inspecciones (SIG-FO-115) y Liberación de contenedores.
// Los índices compuestos que usan están en firestore.indexes.json.
// =========================================================

import { db } from "./firebase-config.js";
import {
  collection, query, where, orderBy, limit, startAfter, getDocs,
  getAggregateFromServer, count, average, Timestamp,
} from "./firestore-medido.js";

const conId = (d) => ({ id: d.id, ...d.data() });

/** Lee una página de `cantidad` documentos después de `cursor`. */
async function pagina(coleccion, condiciones, cantidad, cursor) {
  const snap = await getDocs(query(
    collection(db, coleccion), ...condiciones, ...(cursor ? [startAfter(cursor)] : []), limit(cantidad)
  ));
  return {
    registros: snap.docs.map(conId),
    cursor: snap.docs[snap.docs.length - 1] || cursor,
    hayMas: snap.size === cantidad,
  };
}

async function agregar(coleccion, condiciones, que) {
  const snap = await getAggregateFromServer(query(collection(db, coleccion), ...condiciones), que);
  // El cobro mínimo de un conteo es 1 lectura (1 por cada 1000 registros contados).
  window.MedidorLecturas?.contar(`${coleccion} (conteo)`, 1);
  return snap.data();
}

const igual = (campo, valor) => (valor === undefined || valor === "" || valor === null ? [] : [where(campo, "==", valor)]);

/**
 * Si a una consulta le falta su índice, trae el rango de fechas completo una
 * vez y filtra en el navegador, para que la pantalla siga funcionando.
 */
function conRespaldo({ consulta, rango, clave, cumple }) {
  let guardado = null;
  async function completa(f) {
    if (guardado?.clave !== clave(f)) guardado = { clave: clave(f), registros: await rango(f) };
    return { registros: guardado.registros.filter((r) => cumple(r, f)), cursor: null, hayMas: false };
  }
  return {
    completa,
    olvidar() { guardado = null; },
    async pagina(f, cantidad, cursor) {
      try {
        return await consulta(f, cantidad, cursor);
      } catch (error) {
        if (error?.code !== "failed-precondition" || cursor) throw error;
        console.warn("Falta un índice de Firestore; se lee el rango completo. El enlace para crearlo:", error.message);
        return completa(f);
      }
    },
  };
}

/* ---------- Inspecciones (SIG-FO-115) ---------- */

export const UMBRAL_BAJO = 75;
const PCT = "resultado.porcentajeCumplimiento";
const porFecha = orderBy("actualizadaEn", "desc");

const rangoInspecciones = (f) => [
  where("actualizadaEn", ">=", Timestamp.fromDate(f.desde)),
  where("actualizadaEn", "<=", Timestamp.fromDate(f.hasta)),
  porFecha,
];
const filtrosInspecciones = (f) => [
  ...igual("inspectorUid", f.inspectorUid),
  // Los borradores guardan el turno como texto y los enviados como número.
  ...(f.turno ? [where("turno", "in", [Number(f.turno), String(f.turno)])] : []),
];
const soloBajas = [where("estado", "==", "enviada"), where(PCT, "<", UMBRAL_BAJO)];
const cubreArea = (r, area) => !area || Boolean(r.areas && area in r.areas);

/** El proceso va dentro de un mapa que Firestore no puede consultar: se
 * leen páginas hasta juntar las filas pedidas (casi todo recorrido los cubre). */
async function consultarInspecciones(f, cantidad, cursor) {
  const condiciones = [...filtrosInspecciones(f), ...(f.bajas ? soloBajas : []), ...rangoInspecciones(f)];
  const registros = [];
  let hayMas = true;
  while (hayMas && registros.length < cantidad) {
    const r = await pagina("inspecciones", condiciones, cantidad - registros.length, cursor);
    registros.push(...r.registros.filter((i) => cubreArea(i, f.area)));
    ({ cursor, hayMas } = r);
  }
  return { registros, cursor, hayMas };
}

export const inspecciones = conRespaldo({
  consulta: consultarInspecciones,
  // El inspector solo puede consultar lo suyo (reglas): su uid va siempre.
  rango: async (f) => (await getDocs(query(collection(db, "inspecciones"), ...igual("inspectorUid", f.soloDe), ...rangoInspecciones(f)))).docs.map(conId),
  clave: (f) => [f.soloDe, +f.desde, +f.hasta].join(),
  cumple: (r, f) =>
    (!f.inspectorUid || r.inspectorUid === f.inspectorUid) &&
    (!f.turno || String(r.turno) === String(f.turno)) &&
    (!f.bajas || (r.estado === "enviada" && (r.resultado?.porcentajeCumplimiento ?? 0) < UMBRAL_BAJO)) &&
    cubreArea(r, f.area),
});

/** Total, promedio de cumplimiento de las enviadas y cuántas quedaron bajo
 * el umbral. Cada dato va por separado: si a uno le falta su índice, es null. */
export async function resumenInspecciones(f) {
  const base = [...filtrosInspecciones(f), ...rangoInspecciones(f)];
  const [total, promedio, bajas] = (await Promise.allSettled([
    agregar("inspecciones", base, { v: count() }),
    agregar("inspecciones", [where("estado", "==", "enviada"), ...base], { v: average(PCT) }),
    agregar("inspecciones", [...soloBajas, ...base], { v: count() }),
  ])).map((r) => {
    if (r.status === "rejected") console.warn("Conteo no disponible:", r.reason?.message);
    return r.value?.v ?? null;
  });
  return { total, promedio, segmentos: { bajas } };
}

/* ---------- Liberación de contenedores ---------- */

const CONTENEDORES = "verificaciones_transporte";

function condicionesContenedores(f) {
  if (f.prefijo) { // en todas las fechas
    const { campo, texto, recientes } = f.prefijo;
    return [where(campo, ">=", texto), where(campo, "<=", texto + "\uf8ff"), orderBy(campo),
      ...(recientes ? [orderBy("fechaCreacion", "desc")] : [])];
  }
  // Se filtra por fechaCreacion (la pone el servidor) y no por "fecha" (la
  // arma el dispositivo): así ningún registro queda fuera por un reloj malo.
  return [
    ...igual("aprobado", f.aprobado),
    ...igual("transporte", f.transporte),
    ...igual("inspectorUid", f.inspectorUid),
    where("fechaCreacion", ">=", Timestamp.fromDate(f.desde)),
    where("fechaCreacion", "<=", Timestamp.fromDate(f.hasta)),
    orderBy("fechaCreacion", "desc"),
  ];
}

/** Todos los que cumplen los filtros (para el Excel, o si falta un índice). */
export async function todosLosContenedores(f) {
  const snap = await getDocs(query(collection(db, CONTENEDORES), ...condicionesContenedores(f)));
  return snap.docs.map(conId);
}

/** @param {(r) => boolean} esAprobado  entiende también los registros viejos sin el campo "aprobado" */
export const cumpleContenedor = (r, f, esAprobado) =>
  (f.aprobado === undefined || esAprobado(r) === f.aprobado) &&
  (!f.transporte || r.transporte === f.transporte) &&
  (!f.inspectorUid || r.inspectorUid === f.inspectorUid);

const sinOrdenReciente = (f) => (f.prefijo ? { prefijo: { ...f.prefijo, recientes: false } } : f);

export const crearConsultaContenedores = (esAprobado) => conRespaldo({
  consulta: (f, cantidad, cursor) => pagina(CONTENEDORES, condicionesContenedores(f), cantidad, cursor),
  rango: (f) => todosLosContenedores(f.prefijo ? sinOrdenReciente(f) : { desde: f.desde, hasta: f.hasta }),
  clave: (f) => (f.prefijo ? f.prefijo.campo + f.prefijo.texto : [+f.desde, +f.hasta].join()),
  cumple: (r, f) => Boolean(f.prefijo) || cumpleContenedor(r, f, esAprobado),
});

/** Totales del servidor. `sinCampo`: registros viejos sin el campo "aprobado". */
export async function contarContenedores(f) {
  const contar = async (filtros) => (await agregar(CONTENEDORES, condicionesContenedores(filtros), { n: count() })).n;
  if (f.prefijo) return { total: await contar(sinOrdenReciente(f)) };
  const [total, si, no] = (await Promise.allSettled([
    contar({ ...f, aprobado: undefined }), contar({ ...f, aprobado: true }), contar({ ...f, aprobado: false }),
  ])).map((r) => r.value ?? null);
  if (si === null || no === null) return { total };
  const sinCampo = total === null ? 0 : total - si - no;
  return { total, sinCampo, segmentos: sinCampo ? {} : { si, no } };
}
