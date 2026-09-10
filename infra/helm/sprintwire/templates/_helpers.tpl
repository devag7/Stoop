{{/*
Names. `fullname` is truncated to 63 characters because that is the limit on a
Kubernetes name and a release name plus a chart name reaches it easily.
*/}}
{{- define "sprintwire.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "sprintwire.fullname" -}}
{{- if contains .Chart.Name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "sprintwire.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "sprintwire.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "sprintwire.selectorLabels" -}}
app.kubernetes.io/name: {{ include "sprintwire.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "sprintwire.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "sprintwire.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{/*
Which Secret the pods read.

Either the one this chart writes, or one the operator manages. Both paths end
up here so a template never has to know which it is.
*/}}
{{- define "sprintwire.secretName" -}}
{{- if .Values.existingSecret -}}
{{- .Values.existingSecret -}}
{{- else -}}
{{- include "sprintwire.fullname" . -}}
{{- end -}}
{{- end -}}

{{/*
Refuse to install without a required secret.

`fail` rather than a generated default. Two of these — the auth secret and the
encryption master key — would be regenerated on every `helm upgrade` if this
chart produced them with `randAlphaNum`, and regenerating the master key makes
every stored AI provider key permanently undecryptable. A chart that silently
does that is worse than one that refuses to install.

Skipped entirely when `existingSecret` is set, because then the values are
somebody else's business.
*/}}
{{- define "sprintwire.requireSecret" -}}
{{- $value := index .values .key -}}
{{- if not $value -}}
{{- fail (printf "sprintwire: secrets.%s is required. Set it, or point existingSecret at a Secret you manage. See values.yaml." .key) -}}
{{- end -}}
{{- $value -}}
{{- end -}}

{{/*
The environment every pod shares. `scheduler` is the one thing that differs
between the web Deployment and the dedicated scheduler Deployment, so it is a
parameter rather than part of this.
*/}}
{{- define "sprintwire.env" -}}
- name: NODE_ENV
  value: production
- name: PORT
  value: "3000"
- name: PUBLIC_URL
  value: {{ required "sprintwire: publicUrl is required — auth callbacks and notification links are built from it." .Values.publicUrl | quote }}
- name: BETTER_AUTH_URL
  value: {{ .Values.publicUrl | quote }}
- name: LOG_LEVEL
  value: {{ .Values.app.logLevel | quote }}
- name: SIGNUP_ENABLED
  value: {{ .Values.app.signupEnabled | quote }}
- name: TRUST_PROXY
  value: {{ .Values.app.trustProxy | quote }}
- name: SPRINTWIRE_ICE_SERVERS
  value: {{ .Values.app.iceServers | toJson | quote }}
- name: DATABASE_POOL_MAX
  value: {{ .Values.database.poolMax | quote }}
- name: S3_ENDPOINT
  value: {{ required "sprintwire: storage.endpoint is required." .Values.storage.endpoint | quote }}
- name: S3_REGION
  value: {{ .Values.storage.region | quote }}
- name: S3_BUCKET
  value: {{ .Values.storage.bucket | quote }}
- name: S3_FORCE_PATH_STYLE
  value: {{ .Values.storage.forcePathStyle | quote }}
{{- range $key, $env := dict "databaseUrl" "DATABASE_URL" "valkeyUrl" "VALKEY_URL" "s3AccessKeyId" "S3_ACCESS_KEY_ID" "s3SecretAccessKey" "S3_SECRET_ACCESS_KEY" "betterAuthSecret" "BETTER_AUTH_SECRET" "encryptionMasterKey" "ENCRYPTION_MASTER_KEY" }}
- name: {{ $env }}
  valueFrom:
    secretKeyRef:
      name: {{ include "sprintwire.secretName" $ }}
      key: {{ $env }}
{{- end }}
{{- end -}}
