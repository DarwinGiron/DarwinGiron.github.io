/* ============================================================
   Actividades de FSSC 22000 del Coordinador del SGI (hoja "Actividades
   de FSSC 22000", dic 2026), listas para cargarse como tareas
   recurrentes desde la app (Calendario → «Cargar actividades FSSC 22000»).

   - Cada actividad lleva una "clave" fija: al cargar se omiten las que ya
     existen con esa clave para la misma persona (no se duplican).
   - Las fechas fijas que caen en sábado o domingo pasan al viernes anterior
     (weekendToFriday, ver motor.js).
   - Las fechas que la hoja no da (día del mes, meses de trimestrales,
     cuatrimestrales, semestrales y anuales) son una PROPUESTA: después de
     cargadas se ajustan en cada tarea con «Editar».
   - No se cargan: la diaria 6 (cámaras COR. BHS, marcada N/A), las que dicen
     "cuando aplique" (informe semanal de SACP, capacitaciones FSSC, cambios
     del plan HACCP) ni los eventos especiales: dependen de que ocurra algo.
     Se crean como tarea de una vez («No se repite») cuando haga falta.
   ============================================================ */

const LV = { type: "weekdays" };
const mensual = d => ({ type: "monthly", dayOfMonth: d, weekendToFriday: true });
const cada = n => ({ type: "months", interval: n, weekendToFriday: true });
const anual = { type: "yearly", weekendToFriday: true };

export const ORIGEN_FSSC = "actividades-fssc-2026";

export const ACTIVIDADES_FSSC = [
  // ---------- Diarias (propuesta: lunes a viernes) ----------
  { clave: "d1", grupo: "Diarias", title: "Reporte de horas laboradas", rule: LV, startDate: "2026-12-21" },
  { clave: "d2", grupo: "Diarias", title: "Verificar, aprobar y archivar informes de inspección de inocuidad", rule: LV, startDate: "2026-12-21",
    notes: "Verificar los informes de inspección de inocuidad cargados al Drive, aprobarlos y archivarlos. Reportar los hallazgos de los inspectores a los jefes responsables." },
  { clave: "d3", grupo: "Diarias", title: "Revisar correos y dar seguimiento a requisiciones de clientes", rule: LV, startDate: "2026-12-21" },
  { clave: "d4", grupo: "Diarias", title: "Seguimiento a SACP abiertas y pendientes de entrega (ISOTools)", rule: LV, startDate: "2026-12-21",
    notes: "Tomar evidencias y dar cierre a las SACP en ISOTools." },
  { clave: "d5", grupo: "Diarias", title: "Cambios de documentos del sistema de gestión (ISOTools)", rule: LV, startDate: "2026-12-21" },

  // ---------- Semanales (propuesta: lunes) ----------
  { clave: "s1", grupo: "Semanales", title: "Informe semanal de inspección de inocuidad", rule: { type: "weekly", days: [1] }, startDate: "2026-12-21",
    notes: "Enviar al Ing. Aldo Gómez y a los jefes de los procesos responsables." },

  // ---------- Quincenales ----------
  { clave: "q1a", grupo: "Quincenales", title: "Coordinar entrega de boletas de pago al personal (1.ª quincena)", rule: mensual(15), startDate: "2026-12-21" },
  { clave: "q1b", grupo: "Quincenales", title: "Coordinar entrega de boletas de pago al personal (2.ª quincena)", rule: { type: "monthly", lastBusinessDay: true }, startDate: "2026-12-21" },

  // ---------- Mensuales (propuesta de día del mes; desde enero 2027) ----------
  { clave: "m5", grupo: "Mensuales", title: "Cálculo de indicadores de inocuidad y cuadros de control DIR-TA-001", rule: mensual(5), startDate: "2027-01-01",
    notes: "Gestión y cálculo de indicadores de inocuidad y actualización de cuadros de control DIR-TA-001." },
  { clave: "m1", grupo: "Mensuales", title: "Coordinar compra de hisopos y servicios de análisis de microbiología", rule: mensual(6), startDate: "2027-01-01" },
  { clave: "m6", grupo: "Mensuales", title: "Compartir resultados del indicador de limpieza y sanitización de equipos", rule: mensual(8), startDate: "2027-01-01",
    notes: "Compartir con el personal de producción." },
  { clave: "m2", grupo: "Mensuales", title: "Cotización y toma de muestras de microbiología (SIG-TA-103)", rule: mensual(12), startDate: "2027-01-01",
    notes: "Cafetería y planta. Ver Plan de monitoreo ambiental SIG-TA-103." },
  { clave: "m4", grupo: "Mensuales", title: "Inspección de vidrio y plástico quebradizo", rule: mensual(13), startDate: "2027-01-01",
    notes: "Generar hallazgos y enviarlos a los procesos responsables de corregirlos (presentar al Ing. Aldo Gómez para aprobación)." },
  { clave: "m3", grupo: "Mensuales", title: "Inspección de BPM en planta y cafetería", rule: mensual(14), startDate: "2027-01-01",
    notes: "Reportar hallazgos al Ing. Aldo Gómez y al jefe de Cafetería." },
  { clave: "m12", grupo: "Mensuales", title: "Verificación de PPR (SIG-FO-115)", rule: mensual(19), startDate: "2027-01-01",
    notes: "Ver SIG-FO-115 Inspección de Programas Prerrequisitos." },
  { clave: "m10", grupo: "Mensuales", title: "Coordinar, ejecutar y evaluar simulacro de situaciones de emergencia", rule: mensual(20), startDate: "2027-01-01",
    notes: "Ver SIG-PR-111 Procedimiento para Respuesta a Situaciones de Emergencias y SIG-PR-114 Procedimiento para Preparación de Simulacros de Situaciones de Emergencias." },
  { clave: "m7", grupo: "Mensuales", title: "Programación de vacaciones de inspectores y monitores de inocuidad", rule: mensual(21), startDate: "2027-01-01" },
  { clave: "m11", grupo: "Mensuales", title: "Informe de simulacros e información a las partes interesadas", rule: mensual(22), startDate: "2027-01-01" },
  { clave: "m9", grupo: "Mensuales", title: "Actualizar gráficas de tendencias de pruebas de hisopado y microbiología", rule: mensual(26), startDate: "2027-01-01" },

  // ---------- Trimestrales (propuesta: enero, abril, julio y octubre) ----------
  { clave: "t1", grupo: "Trimestrales", title: "Coordinar reunión del equipo HACCP y enviar agenda preliminar", rule: cada(3), startDate: "2027-01-08",
    notes: "Preparar la agenda preliminar y enviarla una semana antes de la reunión." },
  { clave: "t2", grupo: "Trimestrales", title: "Preparar presentación y material de apoyo para la reunión HACCP", rule: cada(3), startDate: "2027-01-12" },

  // ---------- Cuatrimestrales (propuesta: enero, mayo y septiembre) ----------
  { clave: "c1", grupo: "Cuatrimestrales", title: "Análisis de microbiología de cafetería y planta (SIG-TA-103)", rule: cada(4), startDate: "2027-01-12",
    notes: "Ver Plan de monitoreo ambiental SIG-TA-103." },

  // ---------- Semestrales (propuesta) ----------
  { clave: "e1", grupo: "Semestrales", title: "Ejercicio de trazabilidad del producto", rule: cada(6), startDate: "2027-03-16" },
  { clave: "e2", grupo: "Semestrales", title: "Revisión y actualización de la documentación del Sistema de Gestión de Inocuidad", rule: cada(6), startDate: "2027-06-15",
    notes: "Cada seis meses o cuando surjan cambios." },

  // ---------- Anuales ----------
  { clave: "a3", grupo: "Anuales", title: "Actualización del contexto de la organización", rule: anual, startDate: "2026-12-21",
    notes: "Mínimo una vez al año; en diciembre a más tardar." },
  { clave: "a1", grupo: "Anuales", title: "Gestión de análisis de migración química (SIG-TA-103)", rule: anual, startDate: "2027-01-04",
    notes: "Primera semana de enero de cada año. Ver Plan de monitoreo ambiental SIG-TA-103." },
  { clave: "a6", grupo: "Anuales", title: "Programar auditorías internas y externas", rule: anual, startDate: "2027-01-15",
    notes: "Programar y ejecutar; coordinar con el Ing. Aldo Gómez." },
  { clave: "a8", grupo: "Anuales", title: "Revisar vigencia de acreditación ISO/IEC 17025 de laboratorios de ensayo", rule: anual, startDate: "2027-02-15",
    notes: "Revisar la vigencia y actualizar la documentación asociada de cada laboratorio (certificado de acreditación y alcances)." },
  { clave: "a7", grupo: "Anuales", title: "Validar resultados de análisis de agua, aire y vapor", rule: anual, startDate: "2027-03-15",
    notes: "Solicitar al proceso de Mantenimiento Mecánico." },
  { clave: "a2", grupo: "Anuales", title: "Calibración del luminómetro", rule: anual, startDate: "2027-04-01",
    notes: "1 de abril de cada año." },
  { clave: "a5", grupo: "Anuales", title: "Simulacro de retiro de producto", rule: anual, startDate: "2027-05-17" },
  { clave: "a4", grupo: "Anuales", title: "Minuta de revisión por la dirección", rule: anual, startDate: "2027-06-14" }
];
