#include <stdio.h>

#include "{{name}}.h"

int main(void) {
    printf("%s: 2 + 3 = %d\n", {{nameIdent}}_version(), {{nameIdent}}_add(2, 3));
    return {{nameIdent}}_add(2, 3) == 5 ? 0 : 1;
}
