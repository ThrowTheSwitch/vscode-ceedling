#include "unity.h"
#include "Battery.h"

void setUp(void) {}
void tearDown(void) {}

void test_BatteryShouldReportPercent(void) {
    TEST_ASSERT_EQUAL(50, Battery_Percent(3600));
}
