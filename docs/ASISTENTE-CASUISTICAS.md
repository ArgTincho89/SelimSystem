# Asistente de Ayuda — mapa de casuísticas (v1.23.0)

El asistente de **Ayuda** ejecuta cada caso sobre las pantallas reales de la aplicación: navega, marca lo elegido, abre la ventana que corresponde y completa sus campos a medida que la persona responde. Guarda con el botón real del formulario, así que aplica las mismas validaciones que el uso manual.

Código: `public/js/assistant/assistantFlows.js` (catálogo), `assistantRunner.js` (conversación, confirmación y deshacer), `assistantKit.js` (manejo de pantallas, registro de escrituras y tabla de inversas).

## Reglas comunes a todos los casos

| Regla | Comportamiento |
|---|---|
| Una pregunta por vez | Cada pregunta trae una explicación ("para qué sirve") y opciones grandes numeradas. También se puede escribir: números, importes es-AR (`450.000`, `1.234,56`), fechas (`hoy`, `ayer`, `dd-mm-aaaa`) o texto. |
| Listas filtradas | Solo se ofrece lo que aplica al caso (ver columna "Filtro"). Si no hay nada, el asistente explica por qué y qué hacer antes. |
| Pantalla en vivo | Cada respuesta llena el mismo campo del formulario y lo ilumina. El bien, la obligación, el mes o el aviso elegido queda marcado. |
| Confirmación | Antes de guardar: resumen en palabras + **Sí, guardar** / **No, quiero cambiar algo** / **Cancelar todo**. Los casos **finales** agregan "Atención: no se puede deshacer…". En los casos de eliminar el botón dice **Sí, eliminar**. |
| Eliminar | Toda eliminación de la app (manual o con el asistente) pide confirmación con el nombre de lo que se elimina, **Sí, eliminar** y **Cancelar**. El asistente presiona el mismo botón **Eliminar** de la pantalla y responde por la persona esa confirmación de la app (ya confirmó en la conversación: nunca se pregunta dos veces). Si el servidor rechaza la eliminación (por ejemplo, un registro en uso), se muestra su motivo y no cambia nada. |
| Deshacer última acción | Respuesta → la quita y rearma el formulario con las anteriores. Caso → cierra sus ventanas y vuelve a la pantalla previa. Menú → vuelve al menú y pantalla anteriores. Guardado → pide confirmación ("¿Lo deshago?"), ejecuta la operación inversa y deja el formulario como antes de guardar. Funciona hasta el comienzo de la conversación. |
| Errores | Si la aplicación rechaza el guardado, se muestra el motivo y se vuelve al resumen para corregir. Si un guardado incluyó una escritura sin inversa, se marca como final. |
| Menú | Vuelve al menú principal descartando lo no guardado. |

## Menú principal

1. Alquileres e inquilinos → Bienes
2. Pagar impuestos, servicios y expensas → Obligaciones
3. Ver qué tengo pendiente → Avisos
4. Anotar dinero que entró o salió → Inicio
5. Mis propiedades y vehículos → Bienes
6. Personas, cuentas y categorías → Configuración
7. Corregir algo que salió mal (incluye el submenú **Eliminar algo** con todos los casos de eliminar)
8. Aprender cómo se hace algo (manual paso a paso de la versión 1.22)

## Casos

Leyenda de **Deshacer**: ✅ se deshace con la inversa indicada · ⛔ final (se avisa antes de confirmar) · — no guarda nada.

### Alquileres

| Caso | Pantalla / ventana | Filtro | Preguntas | Deshacer |
|---|---|---|---|---|
| Declarar un alquiler | Bienes → **Declaración de alquiler** | Inmuebles sin alquiler vigente | Inmueble; inquilinos (varios); modalidades (locación/comodato/mutuo); por modalidad: inicio, fin (opcional), moneda, monto, IVA (solo locación), frecuencia de ajuste, índice (si ajusta); quién paga cada obligación del bien; notas | ✅ finalizar sin fecha y quitar la declaración |
| Cobrar el alquiler de un mes | Ver alquiler → Períodos → **Registrar cobro** | Inmuebles con alquiler vigente; meses no cobrados hasta 45 días adelante, vencidos primero | Propiedad; mes; por modalidad: importe (sugiere todo lo pendiente), cuenta, fecha, medio, días del cheque (si es cheque), factura A/B, cuenta del inquilino (si es titular). Un importe menor confirma "pago parcial" | ✅ deshacer cobro |
| Actualizar el monto del alquiler | Ver alquiler → **Actualizar alquiler** | Alquileres vigentes | Propiedad; modalidad (si hay varias); tipo (monto/porcentaje/índice); desde qué vencimiento; valor(es) | ⛔ |
| Terminar un alquiler | Ver alquiler → **Finalizar alquiler** | Alquileres vigentes | Propiedad; fecha de fin | ⛔ |
| Ver un alquiler | Ver alquiler (Resumen) | Alquileres vigentes | Propiedad | — |
| Deshacer un cobro de alquiler | Ver alquiler → Períodos → **Deshacer cobro** | Meses con cobros | Propiedad; mes; motivo | ⛔ |

### Impuestos, servicios y expensas (Obligaciones)

| Caso | Pantalla / ventana | Filtro | Preguntas | Deshacer |
|---|---|---|---|---|
| Pagar una cuenta | Obligaciones (filtradas por bien) → **Registrar pago** | Bienes, obligaciones y vencimientos con algo por pagar a cargo del titular | Bien; obligación; vencimiento; importe (sugiere lo que falta); cuenta (sugerida primero); fecha; categoría; nota (sugerida) | ✅ revertir pago |
| El inquilino pagó todo o parte de una cuenta | → **Resolver obligación pagada por el inquilino** | Vencimientos con saldo del inquilino | Bien, obligación, vencimiento, inquilino, importe de este pago, fecha y nota. Si queda saldo, se puede repetir con el próximo pago | ✅ anular solo ese pago |
| Agregar una obligación | → **Nueva obligación** | Todos los bienes + "Ningún bien" | Bien; nombre; tipo; proveedor; frecuencia; primer vencimiento; moneda; importe estimado; responsable | ✅ quitar la obligación |
| Ver las cuentas de un bien | Obligaciones filtradas | Todos los bienes + "Todas" | Bien | — |
| Revertir un pago mal cargado | → **Revertir pago** | Vencimientos con pagos | Bien; obligación; vencimiento; pago (si hay varios); motivo | ⛔ |
| Anular lo que pagó el inquilino | → **Anular resolución** | Vencimientos con pagos vigentes del inquilino | Bien, obligación, vencimiento, pago por fecha e importe y motivo | ⛔ |
| Cancelar un vencimiento | Botón **Cancelar** de la fila | Vencimientos sin pagos | Bien; obligación; vencimiento | ⛔ |

### Dinero que entró o salió (Inicio)

| Caso | Pantalla / ventana | Preguntas | Deshacer |
|---|---|---|---|
| Anotar un gasto | **Nueva transacción** (Gasto) | Cuenta; categoría; importe; fecha; título (opcional); fijo/variable; bien | ✅ borrar el movimiento (y su atribución) |
| Anotar un ingreso | Nueva transacción (Ingreso) | Cuenta; importe; fecha; factura A/B; título; bien | ✅ borrar el movimiento |
| Anotar un reembolso | Nueva transacción (Reembolso) | Cuenta; categoría; importe; fecha | ✅ borrar el movimiento |
| Pasar dinero entre cuentas | Nueva transacción (Transferencia) | Origen; destino (otra cuenta); importe; importe recibido (si cambia la moneda); fecha; título | ✅ borrar la transferencia |
| Ver cómo va un mes | Inicio en el mes elegido | Mes | — |
| Borrar un movimiento mal cargado | Detalle de la transacción → **Eliminar** → **Sí, eliminar** | Mes; movimiento (excluye transferencias, cobros, pagos de obligaciones y recurrentes) | ⛔ |
| Eliminar una transferencia entre cuentas | Configuración → Cuentas → transferencia → **Eliminar** | Las 30 más recientes | ⛔ |

### Propiedades y vehículos (Bienes)

| Caso | Pantalla / ventana | Preguntas | Deshacer |
|---|---|---|---|
| Agregar un bien | **Nuevo bien** | Inmueble/vehículo; titular; nombre; tipo de inmueble y ubicación, o marca y patente | ✅ borrar el bien |
| Ver la ficha de un bien | Ficha | Bien | — |
| Ver el historial de un bien | Historial | Bien | — |
| Anotar una nota en un bien | Ficha → Notas → **Añadir nota** | Bien; título (opcional); texto | ✅ borrar la nota |

### Personas, cuentas y categorías (Configuración)

| Caso | Pantalla / ventana | Preguntas | Deshacer |
|---|---|---|---|
| Agregar inquilino / titular / proveedor | Configuración → sección → **Agregar …** | ¿Ya existe con otro rol? (elige el registro) o persona/empresa; nombre y apellido o razón social; DNI/CUIT (opcional); teléfono (opcional); categorías (proveedor) | ✅ borrar el registro, o restaurar sus roles anteriores si se agregó a uno existente |
| Agregar una cuenta | **Nueva cuenta** | Nombre; moneda; titular | ✅ borrar la cuenta |
| Agregar una categoría | **Nueva categoría** | Nombre; categoría padre | ✅ borrar la categoría |
| Ver todo lo que se hizo | Logs | — | — |

### Eliminar (Corregir algo que salió mal → Eliminar algo)

Cada caso también aparece en el menú de su tema (columna "Menú"). Todos son ⛔ finales: el resumen nombra lo que se elimina y avisa que no se puede deshacer. Se encuentran escribiendo "eliminar", "borrar", "quitar" o "dar de baja" + el objeto (por ejemplo «quiero eliminar un inquilino»).

| Caso | Menú | Pantalla / botón | Filtro (solo lo que se puede eliminar) | Si el servidor lo rechaza |
|---|---|---|---|---|
| Eliminar un inquilino / titular / proveedor | Personas, cuentas y categorías (inquilino también en Alquileres) | Configuración → sección → tarjeta marcada → **Eliminar** | Registros con ese rol que no figuran en cuentas, bienes (titular vigente) ni obligaciones | "No se puede eliminar: está en uso en cuentas, bienes, contratos, obligaciones o documentos" |
| Eliminar un bien | Mis propiedades y vehículos | Ficha del bien → **Eliminar** | Bienes sin alquiler vigente ni obligaciones | "No se puede eliminar el bien porque tiene … asociados" (movimientos, alquileres, documentos, notas…) |
| Eliminar una nota de un bien | Mis propiedades y vehículos | Ficha → Notas → **Eliminar** | Notas del bien elegido | — |
| Eliminar un documento de un bien | Mis propiedades y vehículos | Ficha → Documentos → **Eliminar** | Documentos del bien elegido | — |
| Eliminar un alquiler terminado | Alquileres e inquilinos | Histórico de alquileres → **Eliminar** | Inmuebles con alquileres que el servidor marca como eliminables (terminados y sin cobros) | Hay que deshacer antes sus cobros |
| Eliminar una obligación | Pagar impuestos, servicios y expensas | Obligaciones → tarjeta → **Eliminar** | Obligaciones activas | — (se cancela; el historial de pagos se conserva) |
| Eliminar una cuenta | Personas, cuentas y categorías | Configuración → Cuentas → **Eliminar** | No principal, sin sub-cuentas y sin movimientos | "Solo se pueden eliminar físicamente cuentas no principales y sin movimientos" (usar **Archivar**) |
| Eliminar una categoría | Personas, cuentas y categorías | Configuración → Categorías → 🗑️ | Todas | El servidor impide borrar categorías con subcategorías o utilizadas en movimientos, comisiones, proveedores, obligaciones, metas o planes de cuotas |
| Eliminar una transferencia | Anotar dinero que entró o salió | Configuración → Cuentas → transferencia → **Eliminar** | Las 30 más recientes | — |
| Borrar un movimiento mal cargado | Anotar dinero que entró o salió | Detalle de la transacción → **Eliminar** | Ver arriba | — |

### Lo pendiente (Avisos)

**Ver qué tengo pendiente** lista hasta 14 avisos ordenados por fecha, marca el elegido en Avisos y continúa con el caso que lo resuelve, con los datos ya elegidos:

| Tipo de aviso | Continúa con |
|---|---|
| Vencimiento próximo, vencido o pago parcial | Pagar una cuenta (bien, obligación y vencimiento preseleccionados) |
| Obligación a cargo del inquilino | El inquilino pagó una cuenta |
| Alquiler por cobrar | Cobrar el alquiler de un mes con el vencimiento del aviso preseleccionado. Se admiten modalidades con días distintos del mismo mes y declaración |
| Cheque de alquiler por cobrar | Marcar solo ese cheque como cobrado (✅ volver a pendiente sin modificar los demás) |
| Cuota con cheque por confirmar | Confirmar imputación (✅ volver a pendiente de confirmar) |
| Comprobante pendiente, contrato por vencer, ajuste próximo, cuota de tarjeta, cuota de crédito, saldo insuficiente | Explicación de qué hacer y botón del aviso marcado |

Deshacer desde un caso abierto por un aviso vuelve a la lista de avisos.
