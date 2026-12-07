---
name: project-orientation
description: Mapea rapidamente la arquitectura, comandos, entrypoints, limites, contratos y riesgos de un repositorio desconocido para responder preguntas o comenzar trabajo con contexto. Usar al incorporarse a un proyecto o antes de una tarea transversal; no usar cuando ya existe contexto suficiente para un cambio estrecho.
---

# Project Orientation

Realiza una exploracion read-only y basada en evidencia. No ejecutes pulls, instalaciones, migraciones ni servidores solo para orientarte.

## Flujo

1. Determina el workspace y lee los AGENTS aplicables. Trata los comandos que mutan estado como pendientes de autorización.
2. Abre `docs/INDEX.md` o el mapa equivalente enlazado por AGENTS o README. Identifica el dominio y los módulos de la pregunta.
3. Consulta solo la arquitectura, reglas e invariantes, ADR y contratos de API, datos e integración aplicables. Si existe metadata de conocimiento, consulta los nodos y relaciones pertinentes con el CLI local descrito en la política de routing.
4. Sigue las referencias a símbolos y pruebas. Contrasta las afirmaciones críticas con código, esquemas, tests o CI. Distingue implementación observada, comportamiento verificado, decisiones aceptadas, planes propuestos, historia, hipótesis y desconocidos.
5. Si falta el mapa, hay contradicciones o las referencias son insuficientes, amplía la búsqueda en pasos acotados por dominio, ruta o símbolo. Usa manifests, CI y entrypoints relevantes. Evita valores secretos.
6. Devuelve solo hallazgos pertinentes, referencias de conocimiento, símbolos, pruebas, límites, contradicciones y dudas. Usa [references/project-map.md](references/project-map.md) cuando la pregunta requiera un mapa más amplio.

## Adopción de conocimiento

- Conserva las instrucciones, la configuración y las fuentes de verdad del repositorio. Para el trabajo material, la etapa de preparación del skill decision-driven-engineering distingue el uso global de la adopción autorizada. Las consultas simples y correcciones mecánicas omiten esa etapa.
- Usa el `scripts/haes-repository.mjs plan --root PROJECT` instalado para el inventario de adopción. Para un alcance independiente que solo autoriza revisar o crear el índice, usa `scripts/haes-bootstrap.mjs plan --root PROJECT`. Resuelve `runtimeRoot` desde `haes-core/installation.json` bajo el hogar efectivo de Codex.
- Genera un índice solo cuando existan fuentes autoritativas revisadas. Para crearlo exige confirmación de propiedad, aprobación exacta de `docs/INDEX.md` y una selección revisada ligada al fingerprint actual. Conserva índices existentes.

## Limites

- No generes un documento en el repo salvo que el usuario lo pida.
- No presentes documentacion antigua como implementacion actual; contrasta con codigo y CI.
- No describas cada carpeta. Prioriza relaciones que cambian decisiones de ingenieria.
- Cuando hay varios repositorios, explica su contrato y ciclo de ejecucion conjunto.
