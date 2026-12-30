// Braces, `;`, and `/` inside parameter lists, as Ceedling 1.2.4's Unity reads them. Its reports live
// under ceedling-1.2.4/.
#include "unity.h"
#include "point.h"

void setUp(void) {}
void tearDown(void) {}

TEST_CASE((Point){1, 2}, 3)
TEST_CASE( (Point){ .x = 4, .y = (5) }, 9 )
void test_compound_literals(Point p, int sum)
{
    TEST_ASSERT_EQUAL(sum, p.x + p.y);
}

TEST_CASE((int[]){1, 2, 3}, 6 / 2)
void test_array_literal(const int *values, int count)
{
    TEST_ASSERT_EQUAL(count, values[2]);
}

// A braced comment { between } markers and tests.
TEST_RANGE([1, 2, 1])
TEST_CASE(7)
void test_after_literals(int n)
{
    TEST_ASSERT_GREATER_THAN(0, n);
}
