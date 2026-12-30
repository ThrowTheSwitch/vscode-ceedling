#include "Battery.h"

int Battery_Percent(int millivolts) {
    return (millivolts - 3000) / 12;
}
