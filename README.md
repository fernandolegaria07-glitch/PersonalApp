# BalanceT · Finanzas, Cuentas T y Tareas (PWA para iPhone)

Aplicación web progresiva (PWA) gratuita, permanente, 100% offline y privada para controlar finanzas personales con **Cuentas T automáticas** (partida doble) y una sección independiente de **Tareas**.

## Qué incluye
- **Resumen:** Patrimonio neto, activos disponibles, deudas, ingresos y gastos del mes, saldos por cuenta y tareas próximas.
- **Cuentas T automáticas:** Cada gasto, ingreso, transferencia, pago de deuda o saldo inicial genera automáticamente su **Cargo (Debe)** y **Abono (Haber)**, calcula **Movimiento Deudor (MD)**, **Movimiento Acreedor (MA)**, **Saldo Deudor (SD)** / **Saldo Acreedor (SA)** y te muestra la **Balanza de Comprobación** cuadrada.
- **Cuentas que rinden:** Mercado Pago, DiDi, Nu y otras apps con un solo saldo, historial de tasas y topes. El rendimiento se calcula día por día y se registra cada mes en la cuenta **406 Rendimientos / Intereses**; con *Ajustar a saldo real* cuadras contra lo que dice tu app.
- **Comparador de rendimientos:** reparte tu dinero entre tus cuentas y ofertas que quieras comparar (por ejemplo, "Nu 14%"), respetando los topes. Te dice qué mover, cuánto ganarías de más al año y cuánto dinero tienes sin rendir.
- **Sección de Tareas:** Independiente de finanzas, con prioridades (Alta/Media/Baja), etiquetas, fechas límite, alertas de vencimiento y barra de progreso.
- **Metas de ahorro:** monto y fecha límite, ligadas a la cuenta donde guardas ese dinero (si rinde, cuenta el rendimiento). Te dice cuánto apartar al mes, si vas a tiempo con tu ritmo real de los últimos 3 meses y reparte el saldo entre metas por prioridad. También metas "a mano" sin cuenta.
- **ISR de rendimientos:** en *Cuentas que rinden → 🧾 ISR* estima la retención del año (0.90% del saldo en 2026, 0.68% en 2027), el interés real (descontando inflación), la parte exenta (saldo promedio hasta 5 UMA, sumando todas tus cuentas) y si debes declarar (> $100,000 de interés real). Con tu tasa marginal estima si pagarías o tendrías saldo a favor, y puedes registrar el ISR retenido como activo a tu favor.
- **Análisis financiero:** cargas o arrastras el PDF digital de los estados financieros de una empresa (reporte anual de la BMV, 10-K de la SEC, en español o inglés) y la app lee las cifras **dentro del teléfono** con pdf.js (incluido en `vendor/pdfjs`, sin internet; el PDF no se sube ni se guarda). Calcula P/U, P/VL, Deuda financiera/Capital (préstamos + bonos + arrendamientos), ROE, rendimiento por dividendo y los márgenes bruto, operativo, antes de impuestos y neto; de cada una dice qué es, la fórmula con sus números y si es buena o mala para la empresa. El precio se trae con el ticker usando tu proxy SIC, y todos los datos se pueden corregir. Con **Guardar en historial** se guardan los números (no el PDF) en tu base local y en tus respaldos: los abres cuando quieras, actualizas el precio, borras los que selecciones y **comparas** dos o más empresas en una tabla que marca la mejor en cada razón.
- **IA que clasifica tus gastos (gratis y sin internet):** al escribir el concepto de un gasto ("Uber", "Spotify", "Farmacia"), la app sugiere sola la categoría 5xx con un modelo **Naive Bayes** que se entrena dentro del teléfono con tus propios gastos (`js/expense-classifier.js`). Arranca con ejemplos comunes y tu historial les gana conforme registras. Muestra qué tan segura está; si eliges la categoría a mano no la cambia. No se envía nada a ningún servidor.
- **IA que detecta gastos raros (gratis y sin internet):** revisa tus gastos de los últimos 30 días contra tus gastos anteriores (`js/expense-anomalies.js`) y avisa en el Resumen de tres cosas: un gasto **mucho más alto de lo normal** en su categoría (z-score robusto con mediana y MAD), un **posible cobro doble** (mismo monto, categoría y concepto en 3 días o menos) y un **concepto nuevo y caro**. Explica cada aviso con números; con *Está bien* no vuelve a avisar de ese gasto (se guarda en el gasto y viaja en tus respaldos).
- **IA que predice tu gasto del mes (gratis y sin internet):** en el Resumen, *🔮 Vas para $X* con un rango, cuánto llevas y la comparación con el mes pasado (`js/spending-forecast.js`). Mezcla tu ritmo de este mes con el **suavizado exponencial** de tus meses anteriores; conforme avanza el mes pesa más tu ritmo. También pronostica por categoría y marca ⚠️ las que van a pasarse de su presupuesto, y te dice qué tanto se equivocó en tus meses pasados (backtest al día 15).
- **Seguridad:** PIN de bloqueo (al abrir y al volver a la app, con espera tras intentos fallidos), respaldo **cifrado con contraseña** (AES-256) y recordatorio de respaldo en el Resumen. En iPhone los respaldos se guardan con *Compartir → Guardar en Archivos*. El PIN no viaja en los respaldos.
- **Local + Respaldo JSON:** Todo se guarda en tu dispositivo (sin cuentas ni suscripciones) con botones para exportar y restaurar respaldos `.json`.

## Probarla en tu Mac ahora mismo
```bash
cd mi-app-finanzas
python3 -m http.server 8080
```
Luego abre `http://localhost:8080` en tu navegador (o desde tu iPhone en la misma red Wi-Fi usando `http://<IP-de-tu-Mac>:8080`).

## Instalarla permanente y gratis en tu iPhone
1. Sube la carpeta `mi-app-finanzas` gratis a **Vercel** (arrastrando la carpeta en [vercel.com](https://vercel.com) o con `npx vercel`) o a **GitHub Pages** (en un repositorio nuevo para tu app).
2. Abre la URL `https://...` en **Safari** desde tu iPhone.
3. Toca el botón **Compartir** (cuadro con flecha hacia arriba) → **Agregar a inicio**.
4. ¡Listo! Quedará con su ícono en tu pantalla de inicio, se abrirá en pantalla completa como app nativa, funcionará sin internet y nunca caducará.

## Estilos

- `css/styles.css`: componentes de la app (tarjetas, botones, ventanas, modo oscuro).
- `css/utilidades.css`: clases pequeñas de una sola propiedad (`fs-12` = letra de 12px, `c-secondary` = texto gris, `mt-8` = margen arriba de 8px, `d-flex`, `gap-8`…). Reemplazan los `style="..."` que antes estaban escritos dentro del código JS.
- Solo se dejan `style="..."` cuando el valor se calcula (anchos de barras, colores por categoría) o cuando el JS lo cambia después.
- Las pruebas de pantallas revisan que cada clase de utilidad se vea igual que su estilo en línea; si una regla de `styles.css` le gana, la prueba falla.

## Pruebas

La app no necesita instalar nada para funcionar; esto es solo para revisar que nada se rompa.

```bash
npm install                         # una sola vez: instala Playwright
npx playwright install chromium webkit   # una sola vez: navegadores de prueba
npm test                            # cálculos + pantallas
npm run test:unit                   # solo cálculos (rápido, no necesita npm install)
npm run test:e2e:iphone             # solo pantallas, con el motor de Safari (iPhone)
npm run test:e2e:ver                # ver las pruebas de pantallas en vivo
```

- **Cálculos** (`tests/*.test.mjs`): contabilidad, rendimientos, comparador, metas, ISR y seguridad.
- **Pantallas** (`tests/e2e/`): abren la app en un iPhone (WebKit) y un Android (Chromium) simulados, sin internet, y recorren las secciones, capturas, Inversiones (compra, venta e ISR), Rendimientos, ISR, Metas, PIN, respaldos y uso sin conexión. Fallan si aparece cualquier error de JavaScript.
- En GitHub, cada Pull Request corre todo solo (`.github/workflows/pruebas.yml`) y muestra ✅ o ❌ antes del merge.

