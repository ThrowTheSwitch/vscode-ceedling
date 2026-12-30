#include "Image.h"

int Image_IsValid(int magic) {
    return magic == 0x5A;
}
