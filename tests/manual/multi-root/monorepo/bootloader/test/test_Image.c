#include "unity.h"
#include "Image.h"

void setUp(void) {}
void tearDown(void) {}

void test_ImageShouldRejectWrongMagic(void) {
    TEST_ASSERT_FALSE(Image_IsValid(0));
}
