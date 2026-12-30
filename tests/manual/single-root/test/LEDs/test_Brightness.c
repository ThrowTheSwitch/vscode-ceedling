#include "unity.h"
#include "Brightness.h"

void setUp(void) {}
void tearDown(void) {}

// The gaps in these tests are deliberate. See src/Brightness.c.
void test_BrightnessShouldScaleToDutyCycle(void) {
    TEST_ASSERT_EQUAL(255, Brightness_ToDutyCycle(100, false));
}

void test_BrightnessShouldLimitToFull(void) {
    TEST_ASSERT_EQUAL(255, Brightness_ToDutyCycle(150, false));
}

void test_BrightnessShouldHalveInNightMode(void) {
    TEST_ASSERT_EQUAL(127, Brightness_ToDutyCycle(100, true));
}
