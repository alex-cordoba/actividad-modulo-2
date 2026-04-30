# Arquitectura general
-----------------------
El sistema implementa una arquitectura event-driven asíncrona desplegada en AWS, diseñada para recibir eventos de telemetría vehicular en tiempo real y disparar alertas por correo ante eventos de tipo Emergency. El flujo se compone de cuatro componentes principales: un API Gateway que actúa como punto único de entrada y aplica control de tráfico (15 req/s, burst 2000); una cola SQS que recibe los eventos directamente desde API Gateway y desacopla la recepción del procesamiento, respaldada por una Dead Letter Queue para captura de fallos; una función Lambda consumidora que detecta eventos Emergency y dispara el envío de correo; y Amazon SES como agente de envío hacia la cuenta Gmail destinataria. Toda la infraestructura se gestiona como código mediante Terraform, garantizando reproducibilidad y trazabilidad de cambios.

![Arquitectura General del Sistma](/imagenes/arquitectura_general.jpeg)

-----------------------

## 1. Atrubutos de calidad

El atributo de calidad priorizado para esta solución es la confiabilidad, entendida como la garantía de que el 100% de los eventos recibidos sean procesados correctamente sin pérdida. La elección se materializa en decisiones arquitectónicas concretas: la introducción de SQS como buffer persistente entre API Gateway y Lambda evita que fallos transitorios en componentes downstream provoquen pérdida de mensajes, y la configuración de reintentos automáticos (3) junto con la DLQ asegura que ningún mensaje se descarte silenciosamente, incluso ante fallos repetidos. Otros atributos como la latencia se podrían considerar afectados, ya que se acepta sacrificar algunos segundos de demora a cambio de garantías de entrega.

Aunque la confiabilidad es el atributo principal, otros atributos de calidad fueron considerados y soportados por la arquitectura. La disponibilidad se refuerza mediante la recuperación ante fallas que implementa la DLQ: los mensajes que fallan tres veces no se pierden, sino que quedan aislados para análisis manual, evitando loops y permitiendo continuidad operativa. El desempeño se aborda mediante el procesamiento paralelo de batches en Lambda, manteniendo la entrega del correo dentro del rango requerido. La seguridad se refuerza con el principio de mínimo privilegio en IAM y el uso de IAM Roles para autenticar SES, evitando credenciales expuestas. Finalmente, la observabilidad se garantiza con logs estructurados con timestamps en CloudWatch, satisfaciendo el requerimiento explícito de trazabilidad de los eventos Emergency y los envíos de correo.

| Atributo de Calidad | Mecanismo Arquitectónico | Descripción del Soporte | Nivel de Impacto |
|---|---|---|---|
| **Confiabilidad** | Dead Letter Queue (DLQ) | Los mensajes que fallan tres veces son aislados, evitando pérdida de datos y loops infinitos. | 🔴 Alto |
| **Disponibilidad** | Recuperación ante fallas vía DLQ | Los mensajes fallidos no interrumpen el flujo operativo; quedan retenidos para análisis manual y permiten continuidad del sistema. | 🟠 Medio-Alto |
| **Desempeño** | Procesamiento paralelo de batches en Lambda | La ejecución en paralelo garantiza que la entrega de correos se mantenga dentro del rango de tiempo requerido. | 🟠 Medio-Alto |
| **Seguridad** | IAM con mínimo privilegio + IAM Roles para SES | Se eliminan credenciales expuestas y se restringe el acceso interno entre componentes (SQS, Lambda, DynamoDB, SES) usando IAM Roles con mínimo privilegio. El endpoint público de API Gateway opera sin autenticación, decisión aceptable en el contexto del reto. | 🟡 Medio |
| **Observabilidad** | Logs estructurados con timestamps en CloudWatch | Permite trazabilidad completa de eventos `Emergency` y envíos de correo, cumpliendo el requerimiento explícito de auditoría. | 🟡 Medio |

> **Nota:** El nivel de impacto refleja la criticidad del atributo dentro de la arquitectura descrita, siendo la **confiabilidad** el atributo principal que guía las decisiones de diseño.

-----------------------

## 2. Tácticas de arquitectura
Las tácticas de arquitectura son decisiones de diseño aplicadas para cumplir el atributo de calidad principal del sistema y soportar los requisitos del reto. En este caso, las tácticas se agrupan principalmente en disponibilidad, rendimiento y mantenibilidad/operabilidad.
### 2.1 Regulación de la tasa de llegada (performance / control de carga)
Se utiliza el mecanismo de token bucket de API Gateway para absorber ráfagas de tráfico y evitar el throttling, aun cuando la tasa de llegada del script k6 supera la tasa nominal de procesamiento. Esta táctica permite aceptar las 1 000 peticiones sin rechazos HTTP 429, controlando la carga de entrada del sistema.
### 2.2 Desacoplamiento mediante cola de mensajes (disponibilidad y rendimiento)
Se inserta SQS entre API Gateway y Lambda para desacoplar la ingesta del procesamiento. La cola actúa como un buffer elástico que almacena temporalmente los eventos y permite que Lambda procese a su propio ritmo, evitando pérdida de mensajes y reduciendo el impacto de picos de carga.
### 2.3 Tolerancia a fallos mediante reintentos y aislamiento (disponibilidad: recuperación).
Se implementan mecanismos de retry, DLQ y manejo parcial de fallos. VisibilityTimeout permite que los mensajes no confirmados vuelvan a estar disponibles; maxReceiveCount limita los reintentos antes de enviar el mensaje a la DLQ; y ReportBatchItemFailures permite confirmar los mensajes exitosos dentro de un batch aunque uno falle. Esto habilita recuperación automática y degradación controlada.

La tolerancia a fallos se estructura en tres capas:

#### Detectar Fallos (Detect Faults)
- **Monitor (CloudWatch)**: Se capturan logs estructurados en CloudWatch para detectar patrones de fallo en tiempo real.
- **Timestamp (logs con hora exacta)**: Cada evento registra timestamps precisos de infraestructura, permitiendo trazabilidad completa del ciclo de vida del mensaje.
- **Exception Detection (try/catch + Promise.allSettled)**: La Lambda detecta excepciones mediante bloques try/catch envueltos alrededor del procesamiento de cada evento, y utiliza `Promise.allSettled()` para capturar tanto éxitos como rechazos sin interrumpir el procesamiento del batch.

#### Recuperarse de Fallos (Recover from Faults)
- **Retry (maxReceiveCount = 3 en SQS)**: Cada mensaje que falla es automáticamente devuelto a la cola de SQS gracias a `VisibilityTimeout`. El parámetro `maxReceiveCount` se configura en 3, permitiendo hasta 3 reintentos antes de derivar a la DLQ.
- **Exception Handling (try/catch en Lambda)**: El manejador de la Lambda captura excepciones de manera granular por cada evento, permitiendo que fallos aislados no detengan el procesamiento del batch completo.
- **Graceful Degradation (ReportBatchItemFailures)**: La Lambda reporta solo los eventos fallidos usando `ReportBatchItemFailures`, confirmando los éxitos y dejando los fallos para reintentos. Esto evita loops infinitos y permite degradación controlada del sistema.

#### Prevenir Fallos (Prevent Faults)
- **Transactions (at-least-once delivery de SQS)**: SQS garantiza entrega al-menos-una-vez mediante su semántica transaccional, asegurando que ningún mensaje se pierda entre el reconocimiento y el procesamiento.
- **Exception Prevention (validación de variables de entorno al inicio)**: La función Lambda valida todas las variables de entorno requeridas (SES role, DynamoDB table name, etc.) al inicio de la ejecución, evitando fallos tardíos causados por configuración incompleta.

### 2.4 Procesamiento concurrente dentro del batch (rendimiento)
La Lambda procesa los registros del batch en paralelo con Promise.allSettled(), aprovechando la concurrencia para aumentar el throughput. Esta táctica reduce el tiempo total de ejecución sin exceder el límite de instancias disponibles.
### 2.5 Eliminación de intermediarios (rendimiento y eficiencia de recursos)
API Gateway se integra directamente con SQS mediante una integración de servicio AWS, evitando un Lambda intermedio en la ruta de ingesta. Con esto se reduce latencia, se elimina un cuello de botella y se reserva la concurrencia de Lambda para el procesamiento real.
### 2.6 Monitoreo y medición de latencia (disponibilidad: detección / operabilidad)
Se usan timestamps de infraestructura y trazabilidad operacional para medir el tiempo total del flujo y validar el SLA. SQS aporta el tiempo de recepción del mensaje y Lambda registra el momento de confirmación del envío, permitiendo obtener una métrica objetiva, trazable y consultable.
### 2.7 Separación de responsabilidades entre logs y datos de negocio (mantenibilidad / operabilidad)
Se separan dos fuentes de información: DynamoDB para los timestamps de negocio y consultas estructuradas, y CloudWatch Logs para observabilidad operacional. Esto facilita el análisis, evita mezclar auditoría con trazas técnicas y simplifica el mantenimiento del sistema.


## 3. API Gateway

Se eligió Amazon API Gateway como punto único de entrada del sistema. Esta decisión responde principalmente a la necesidad de centralizar ciertas responsabilidades como el control de tráfico, en un solo componente, desacoplando a los usuarios (vehículos en este caso) de la implementación interna del backend. El API Gateway permite implementar el requerimiento no funcional relacionado a la tasa de peticiones máxima, mediante su mecanismo nativo de Token Bucket, asociado al atributo de calidad de disponibilidad. Adicionalmente, aporta a la modificabilidad al permitir cambios en políticas de tráfico sin tocar el backend.

> **Nota sobre autenticación:** El endpoint está configurado con `authorization = "NONE"`, lo que significa que es públicamente accesible sin credenciales. Esta decisión es aceptable en el contexto del reto (simulación con k6), donde no se requiere autenticar vehículos. La seguridad del sistema se aplica en la capa interna: IAM Roles con mínimo privilegio controlan el acceso entre API Gateway, SQS, Lambda, DynamoDB y SES. En un entorno productivo real se debería incorporar un mecanismo de autenticación (API Key, Cognito o mTLS) en este punto de entrada.

```mermaid
flowchart TD
    subgraph Interacción Usuario - API Gateway - SQS
        k6["<b>Entrada — k6-script.js </b>
        ─────────────────
        Envía 1000 eventos a través de 10 VUs
        con una tasa de 15 req/s y burst de 2000"]

        APIGW["<b>API Gateway</b>
        ─────────────────
        Valida el request HTTP
        Aplica control de tráfico con Token Bucket
        (15 req/s, burst 2000)"]

        SQS["<b>Resultado — SQS</b>
        ─────────────────
        Mensaje encolado en SQS
        Disponible para consumo por Lambda Handler"]

        k6 -->|"HTTP POST application/json"| APIGW
        APIGW -->|"Forwarding del mensaje"| SQS
    end
```
-----------------------
## 4. SQS + Dead Letter Queue
Se eligió Amazon SQS con su correspondiente Dead Letter Queue (DLQ) como mecanismo de buffering y recuperación de fallos. Esta es la decisión arquitectónica más importante del sistema, ya que resuelve el desfase fundamental entre la tasa de entrada de eventos y la capacidad de procesamiento del backend, una función lambda como principal componente en este caso. Esta elección corresponde al patrón Queue-Based Load Leveling, una táctica clave del atributo de confiabilidad. El SQS actúa como buffer que absorbe los picos de tráfico y permite a Lambda consumir mensajes a un ritmo controlado.

-----------------------
## 5. AWS Lambda
Se eligió AWS Lambda como motor de procesamiento de eventos. La decisión se fundamenta en tres criterios: el modelo de cobro por uso (proveniente de los request en rafaga del script k6), el escalamiento automático e instantáneo hasta el límite configurado, y la integración nativa con SQS. La función lambda está configurada con batch_size = 10 y procesamiento paralelo interno mediante Promise.allSettled. Los logs estructurados con timestamps generados por la función satisfacen el requerimiento explícito de trazabilidad (registro de hora de recepción del evento Emergency y hora de envío exitoso del correo), apoyando también el atributo de observabilidad.


```mermaid
flowchart TD
    subgraph Interacción SQS - Lambda - Resultado
        SQS["<b>SQS Queue</b>
        ─────────────────
        Recibe mensajes encolados
        Actúa como buffer de tráfico
        Aplica patrón Queue-Based Load Leveling"]

        LAMBDA["<b>Lambda Handler</b>
        ─────────────────
        Consume mensajes a ritmo controlado
        Procesa en batches de forma paralela
        Reintenta hasta 3 veces por mensaje"]
        

        RESULTADO["<b>Resultado</b>
        ─────────────────
        Evento registrado en DynamoDB
        Correo enviado vía SES
        Log estructurado en CloudWatch"]

        SQS -->|"Trigger por batch de mensajes"| LAMBDA
        LAMBDA -->|"Procesamiento exitoso"| RESULTADO
        LAMBDA -->|"3 fallos consecutivos"| DLQ

        DLQ["<b>Dead Letter Queue</b>
        ─────────────────
        Aísla mensajes fallidos
        Evita loops infinitos
        Permite análisis manual"]
    end
```
-----------------------
## 6. Amazon SES
Se eligió Amazon SES como agente de envío de correos electrónicos. Aunque en la actividad se especifica que el destinatario debe ser una cuenta Gmail personal, no obliga al uso del SMTP de Gmail, lo cual abre la puerta a una solución más robusta dentro del ecosistema AWS. Esta decisión fortalece la seguridad con la combinación SES ↔ IAM, la disponibilidad y desempeño, ya que SES opera dentro de la red interna de AWS, ofreciendo latencias predecibles (<500ms) y la interoperabilidad, manteniendo todos los componentes dentro del ecosistema AWS simplificando el monitoreo unificado.

-----------------------

## 7. Diagrama de flujo del sistema con tácticas de arquitectura

```mermaid
flowchart TD

    %% ══════════════════════════════════════════════════════════════
    %% FLUJO DEL SISTEMA — TÁCTICAS DE ARQUITECTURA
    %% ══════════════════════════════════════════════════════════════

    K6(["🚀 Script k6\n1 000 peticiones · burst"])

    subgraph INGESTA["  ⚡ CAPA DE INGESTA  "]
        APIGW["🌐 API Gateway\n───────────────────────\nREST API · AWS Service Integration"]
    end

    subgraph DESAC["  🗂️ CAPA DE DESACOPLAMIENTO  "]
        SQS[("📬 Amazon SQS\n───────────────────────\nCola principal")]
    end

    subgraph PROC["  ⚙️ CAPA DE PROCESAMIENTO  "]
        LAMBDA["λ AWS Lambda\n───────────────────────\nBatch Processor · Node.js\nEvent Source Mapping"]
    end

    subgraph PERSIST["  💾 CAPA DE PERSISTENCIA & OBSERVABILIDAD  "]
        direction LR
        DDB[("🗃️ DynamoDB\nCoordenadas · ses_email_sent_at · contadores atómicos")]
        CW["📋 CloudWatch Logs\nTrazas operacionales"]
    end

    DLQ[("☠️ Dead Letter Queue\nMensajes fallidos")]

    %% ══════════════════════════════════════════════════════════════
    %% FLUJO PRINCIPAL
    %% ══════════════════════════════════════════════════════════════

    K6        -->|" 1 000 req / burst "| APIGW
    APIGW     -->|" Direct Service Integration\n sin Lambda intermedio "| SQS
    SQS       -->|" Event Source Mapping\n batch de mensajes "| LAMBDA
    LAMBDA    -->|" PutItem · timestamp "| DDB
    LAMBDA    -->|" emit logs "| CW
    LAMBDA    -.->|" maxReceiveCount excedido "| DLQ

    %% ══════════════════════════════════════════════════════════════
    %% TÁCTICAS DE ARQUITECTURA
    %% ══════════════════════════════════════════════════════════════

    T61["📌 T6.1 · Regulación de tasa de llegada\n· Token Bucket en API Gateway\n· Absorbe ráfagas sin rechazar peticiones\n· ✓ 0 errores HTTP 429\n▸ Rendimiento / Control de carga"]

    T65["📌 T6.5 · Eliminación de intermediarios\n· Integración directa API GW → SQS\n· Sin Lambda en la ruta de ingesta\n· ✓ Menor latencia · Más concurrencia disponible\n▸ Rendimiento · Eficiencia de recursos"]

    T62["📌 T6.2 · Desacoplamiento por cola\n· SQS como buffer elástico\n· Lambda procesa a su propio ritmo\n· ✓ Sin pérdida de mensajes ante picos\n▸ Disponibilidad · Rendimiento"]

    T64["📌 T6.4 · Procesamiento concurrente\n· Promise.all() sobre los registros del batch\n· Paralelismo interno sin overhead adicional\n· ✓ Maximiza throughput por invocación\n▸ Rendimiento"]

    T63["📌 T6.3 · Tolerancia a fallos\n· VisibilityTimeout → reintento automático\n· maxReceiveCount → límite de reintentos\n· ReportBatchItemFailures → fallo parcial de batch\n· ✓ Recuperación automática · Degradación controlada\n▸ Disponibilidad: recuperación"]

    T66["📌 T6.6 · Monitoreo y medición de latencia\n· Timestamps de SQS — recepción del mensaje\n· Timestamps de Lambda — confirmación de envío\n· ✓ Métrica objetiva, trazable y consultable\n▸ Disponibilidad: detección · Operabilidad"]

    T67["📌 T6.7 · Separación de responsabilidades\n· DynamoDB → auditoría y consultas de negocio\n· CloudWatch → trazabilidad operacional\n· ✓ Sin mezcla de auditoría con logs técnicos\n▸ Mantenibilidad · Operabilidad"]

    %% ══════════════════════════════════════════════════════════════
    %% ASOCIACIONES TÁCTICAS → COMPONENTES DEL FLUJO
    %% ══════════════════════════════════════════════════════════════

    T61 -. " aplica " .-> APIGW
    T65 -. " aplica " .-> APIGW
    T62 -. " aplica " .-> SQS
    T64 -. " aplica " .-> LAMBDA
    T63 -. " aplica " .-> LAMBDA
    T63 -. " gestiona " .-> DLQ
    T66 -. " mide " .-> DDB
    T66 -. " mide " .-> CW
    T67 -. " aplica " .-> DDB
    T67 -. " aplica " .-> CW

    %% ══════════════════════════════════════════════════════════════
    %% ESTILOS
    %% ══════════════════════════════════════════════════════════════

    classDef client  fill:#064e3b,stroke:#34d399,stroke-width:2.5px,color:#d1fae5,font-weight:bold
    classDef service fill:#0c1a3a,stroke:#60a5fa,stroke-width:2.5px,color:#bfdbfe,font-weight:bold
    classDef queue   fill:#1e1b4b,stroke:#818cf8,stroke-width:2px,color:#e0e7ff
    classDef dlq     fill:#450a0a,stroke:#f87171,stroke-width:2px,color:#fecaca,font-style:italic
    classDef tactic  fill:#1c1917,stroke:#fbbf24,stroke-width:1.5px,color:#fef3c7

    class K6 client
    class APIGW,LAMBDA service
    class SQS,DDB,CW queue
    class DLQ dlq
    class T61,T62,T63,T64,T65,T66,T67 tactic
```

#### Presentado por:
- Jorge Astaiza
- Alejandro Henao
- Santiago Alcazar