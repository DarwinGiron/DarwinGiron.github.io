// =========================================================
// consultas.js
// Consultas del historial de liberaciones, pensadas para leer lo mínimo:
// cada página pide solo las filas que se ven, y los conteos los hace el
// servidor (una lectura por conteo, sin descargar documentos).
//
// Índices compuestos que necesitan (ver firestore.indexes.json): fecha +
// timestamp, y cada filtro (maquina, turno, limpiezaSanitizacion, cliente,
// inspectorUid) + fecha + timestamp. Firestore los combina entre sí cuando
// hay varios filtros a la vez. Las búsquedas por orden o por inicio del
// nombre del cliente usan los índices simples, que ya existen solos.
// =========================================================

import { auth, db } from "./firebase-config.js";

const COLECCION = "liberaciones";
const FIN_DE_PREFIJO = "\uf8ff";

/**
 * @typedef {Object} Filtros
 * @property {string} inicio  fecha ISO mínima
 * @property {string} fin     fecha ISO máxima
 * @property {string} [maquina]
 * @property {number} [turno]
 * @property {boolean} [cumple]
 * @property {string} [cliente]       nombre exacto
 * @property {string} [inspectorUid]
 * @property {{campo: "ordenNo"|"cliente", texto: string}} [prefijo]
 *   busca por inicio del texto en TODOS los meses; ignora los demás filtros
 */

function igualdades(f) {
  return [
    ["maquina", f.maquina],
    ["turno", f.turno],
    ["limpiezaSanitizacion", f.cumple],
    ["cliente", f.cliente],
    ["inspectorUid", f.inspectorUid],
  ].filter(([, valor]) => valor !== undefined && valor !== "" && valor !== null);
}

/** Trae `cantidad` liberaciones a partir de `cursor` (el último documento ya leído). */
export async function traerLiberaciones(f, cantidad, cursor) {
  let q = db.collection(COLECCION);
  if (f.prefijo) {
    const { campo, texto } = f.prefijo;
    q = q.where(campo, ">=", texto).where(campo, "<=", texto + FIN_DE_PREFIJO).orderBy(campo);
  } else {
    igualdades(f).forEach(([campo, valor]) => { q = q.where(campo, "==", valor); });
    q = q.where("fecha", ">=", f.inicio).where("fecha", "<=", f.fin)
      .orderBy("fecha", "desc").orderBy("timestamp", "desc");
  }
  if (cursor) q = q.startAfter(cursor);
  const snap = await q.limit(cantidad).get();
  return {
    registros: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
    cursor: snap.docs[snap.docs.length - 1] || cursor || null,
  };
}

/** Un solo registro por id (null si no existe). */
export async function leerLiberacion(id) {
  const snap = await db.collection(COLECCION).doc(id).get();
  return snap.exists ? { id, ...snap.data() } : null;
}

/** Respaldo si falta un índice: el mes completo, como se hacía antes. */
export async function leerMesCompleto(inicio, fin) {
  const snap = await db.collection(COLECCION)
    .where("fecha", ">=", inicio).where("fecha", "<=", fin).orderBy("fecha", "desc").get();
  const momento = (r) => r.timestamp?.toMillis?.() || 0;
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || momento(b) - momento(a));
}

/** ¿El registro cumple los filtros? (solo para el respaldo de arriba) */
export function cumpleFiltros(r, f) {
  return igualdades(f).every(([campo, valor]) => r[campo] === valor);
}

function valorRest(v) {
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return { integerValue: String(v) };
  return { stringValue: v };
}

/**
 * Cuenta en el servidor las liberaciones que cumplen los filtros. El SDK
 * "compat" que usa esta app no trae count(), así que se llama al servicio
 * directamente, con la sesión del usuario. Devuelve null si no se pudo.
 */
export async function contarLiberaciones(f) {
  try {
    const proyecto = db.app.options.projectId;
    const token = await auth.currentUser.getIdToken();
    const condicion = (campo, op, valor) =>
      ({ fieldFilter: { field: { fieldPath: campo }, op, value: valorRest(valor) } });
    const orden = (campo) => ({ field: { fieldPath: campo }, direction: "DESCENDING" });
    const respuesta = await fetch(
      `https://firestore.googleapis.com/v1/projects/${proyecto}/databases/(default)/documents:runAggregationQuery`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          structuredAggregationQuery: {
            aggregations: [{ alias: "n", count: {} }],
            structuredQuery: {
              from: [{ collectionId: COLECCION }],
              where: { compositeFilter: { op: "AND", filters: [
                ...igualdades(f).map(([campo, valor]) => condicion(campo, "EQUAL", valor)),
                condicion("fecha", "GREATER_THAN_OR_EQUAL", f.inicio),
                condicion("fecha", "LESS_THAN_OR_EQUAL", f.fin),
              ] } },
              // El mismo orden que la lista, para usar el mismo índice.
              orderBy: [orden("fecha"), orden("timestamp")],
            },
          },
        }),
      }
    );
    if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status}: ${(await respuesta.text()).slice(0, 300)}`);
    const datos = await respuesta.json();
    const n = Number(datos[0]?.result?.aggregateFields?.n?.integerValue);
    window.MedidorLecturas?.contar(`${COLECCION} (conteo)`, Math.max(1, Math.ceil(n / 1000)));
    return Number.isFinite(n) ? n : null;
  } catch (error) {
    console.warn("No se pudo contar en el servidor:", error);
    return null;
  }
}
