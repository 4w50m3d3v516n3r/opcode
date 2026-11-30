#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    printf("Hello from {{name}}!\n");
    for (int i = 1; i < argc; i++)
        printf("  argument %d: %s\n", i, argv[i]);
    return EXIT_SUCCESS;
}
