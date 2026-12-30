#include "unity.h"
#include "Menu.h"

void setUp(void) {}
void tearDown(void) {}

void test_MenuShouldWrapAround(void) {
    TEST_ASSERT_EQUAL(0, Menu_Next(3, 4));
}
