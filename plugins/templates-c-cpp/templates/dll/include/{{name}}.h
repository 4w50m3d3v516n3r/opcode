#pragma once

#ifdef __cplusplus
extern "C" {
#endif

{{#exports_declspec}}
/* Exports chosen in the source with __declspec(dllexport). */
#ifdef {{NAME_UPPER}}_BUILD
#define {{NAME_UPPER}}_API __declspec(dllexport)
#else
#define {{NAME_UPPER}}_API __declspec(dllimport)
#endif
{{/exports_declspec}}
{{#exports_def}}
/* Exports listed in src/{{name}}.def. */
#define {{NAME_UPPER}}_API
{{/exports_def}}

{{NAME_UPPER}}_API int {{nameIdent}}_add(int a, int b);
{{NAME_UPPER}}_API const char *{{nameIdent}}_version(void);

#ifdef __cplusplus
}
#endif
