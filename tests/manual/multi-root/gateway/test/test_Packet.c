#include "unity.h"
#include "Packet.h"

void setUp(void) {}
void tearDown(void) {}

void test_PacketShouldAddHeader(void) {
    TEST_ASSERT_EQUAL(12, Packet_Length(8));
}
