#include "Codec.h"

int Codec_Encode(int value) {
    return value ^ 0x20;
}
