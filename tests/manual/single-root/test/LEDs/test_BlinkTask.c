#include "unity.h"
#include "BlinkTask.h"

void setUp(void) {
    BlinkTask_Init();
}
void tearDown(void) {}

void test_BlinkTaskShouldStartWithLedOff(void) {
    TEST_ASSERT_FALSE(BlinkTask_IsLedOn());
}

void test_BlinkTaskShouldToggleLed(void) {
    BlinkTask_Run();
    TEST_ASSERT_TRUE(BlinkTask_IsLedOn());
    BlinkTask_Run();
    TEST_ASSERT_FALSE(BlinkTask_IsLedOn());
}
