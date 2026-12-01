# Diseño: Calibración de Incrementos Salariales (Fase 2 de Evaluaciones)

## Objetivo
Continuar el ciclo de Evaluaciones Anuales de Desempeño después de que los supervisores evalúan a su personal: permitir que RH defina el tope de incremento (%) y la periodicidad del sueldo, calcular la bolsa acumulada en pesos por **Gerencia**, y habilitar a cada **Gerente de Área** (mediante el permiso `calibracion`) a redistribuir porcentajes entre sus colaboradores **sin exceder la bolsa en pesos acumulada** de su gerencia.

## Reglas de Negocio Confirmadas
1. **Origen de datos:** Los sueldos (`Sueldo`), `Departamento` y `Gerencia` se leen desde el mismo Excel de incidencias/padrón que RH sube a la campaña de evaluaciones (y también se pueden editar `departamento` y `gerencia` en el Padrón de Empleados).
2. **Privacidad de sueldos:** Los sueldos se almacenan exclusivamente dentro de los registros de la campaña de evaluación y nunca se muestran a supervisores regulares.
3. **Cálculo base y bolsa:**
   - `% sugerido = (calificacionFinal / 100) * topePorcentaje`
   - `Incremento sugerido ($) = sueldoActual * (% sugerido / 100)`
   - `Bolsa Autorizada de la Gerencia ($) = Σ Incremento sugerido ($)` de todos los colaboradores evaluados de esa gerencia.
4. **Redistribución sin tope individual:** El gerente puede subir o bajar el `%` de cada colaborador libremente (incluso arriba del tope base, ej. >7%) siempre y cuando `Σ Incremento ajustado ($) <= Bolsa Autorizada ($)` (con tolerancia de centavos `$0.01`).
5. **Periodicidad configurable:** RH selecciona la periodicidad del sueldo en la campaña (`mensual`, `quincenal`, `semanal`, `diario`).
6. **Permisos y catálogo:**
   - Nuevo módulo `calibracion` en `PortalModuleId` y `assignedGerencias?: string[]` en `PortalUser`.
   - Catálogo `Departamento → Gerencia` configurable por RH para asignar automáticamente gerencias a partir del departamento.

## Enfoque Elegido
**Enfoque A — Integrado en el módulo de Evaluaciones Anuales** como pestaña dedicada **"Calibración Salarial"** (y acceso directo para usuarios con permiso `calibracion`), compartiendo campaña, importador Excel inteligente y exportación final a Excel.
