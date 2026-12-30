#include "unity.h"
#include "Codec.h"

void setUp(void) {}
void tearDown(void) {}

void test_CodecShouldFlipCase(void) {
    TEST_ASSERT_EQUAL('a', Codec_Encode('A'));
}
