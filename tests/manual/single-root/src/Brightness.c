#include "Brightness.h"

// Its tests deliberately leave gaps, so a coverage run shows each kind of coverage. No test gives
// a negative percent, so that branch is only partly taken and its line never runs. No test calls
// Brightness_StepToward() at all.
int Brightness_ToDutyCycle(int percent, bool night_mode) {
    if (percent < 0) {
        return 0;
    }
    if (percent > 100) {
        percent = 100;
    }
    if (night_mode) {
        percent /= 2;
    }
    return (percent * 255) / 100;
}

int Brightness_StepToward(int current, int target) {
    if (current < target) {
        return current + 1;
    }
    return (current > target) ? current - 1 : current;
}
