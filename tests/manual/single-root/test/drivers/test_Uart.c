#include "unity.h"
#include "Uart.h"

void setUp(void) {}
void tearDown(void) {}

void test_UartShouldComputeDivisor(void) {
    TEST_ASSERT_EQUAL_UINT32(104, Uart_Divisor(16000000, 9600));
}
