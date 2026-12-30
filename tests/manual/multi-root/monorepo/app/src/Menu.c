#include "Menu.h"

int Menu_Next(int item, int count) {
    return (item + 1) % count;
}
